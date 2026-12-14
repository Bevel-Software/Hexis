import path from 'node:path';
import type { IFsProbe, ITreeWalker, TreeWalkOptions, WalkListener, WalkResult, WalkedEntry } from '../../shared/fs.contract.js';
import { isSkippedEntry } from '../../shared/fs.contract.js';
import { comparePathComponents } from '../../shared/path-order.js';
import { BevelIgnoreStack, walkFiles, walkTree } from '../kb-fs/index.js';

/** One space of the repository whose default branch is walked: the folder it shows, and its nodes. */
export interface WalkedSpace {
  /** The folder of the repository the space shows; `''` for the whole repository. */
  readonly folder: string;
  /** What is directly in the folder at `inside` (`''`: the top of the space); null when no folder is there. */
  list(inside: string): Promise<Array<{ name: string; folder: boolean }> | null>;
  /** The text of the file at `inside`; null when there is none, or its node keeps no text. */
  text(inside: string): Promise<string | null>;
}

const folderEntry = (name: string): WalkedEntry => ({ name, isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false });
const fileEntry = (name: string): WalkedEntry => ({ name, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false });

/**
 * The tree of a default branch, as it is listed (plan stage 3: "reading,
 * listing and the tree come from nodes"; D73: the folder tree is read from
 * each node's path).
 *
 * Inside the folder a space shows, a folder holds what the space's nodes say
 * it holds: a file written a moment ago is there before git has it, and one
 * removed is gone. Everything else (the workspace folder, what lies beside
 * the repository, a path of the repository in no space) is listed from the
 * working copy, as before. The folders that lead down to a space are there
 * even when the working copy does not have them yet.
 *
 * It is walked by the one tree walk the working copy and the repository use
 * (`walkTree`), so the skip list, `.bevelignore` and the order are the same.
 */
export class DefaultBranchTree implements ITreeWalker {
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

  /** The space that shows the repository path, the deepest when two do, and the path inside it. */
  private spaceAt(repoPath: string): { space: WalkedSpace; inside: string } | null {
    let best: WalkedSpace | null = null;
    for (const space of this.spaces) {
      const holds = space.folder === '' || repoPath === space.folder || repoPath.startsWith(`${space.folder}/`);
      if (holds && (best === null || space.folder.length > best.folder.length)) best = space;
    }
    if (best === null) return null;
    return { space: best, inside: best.folder === '' ? repoPath : repoPath === best.folder ? '' : repoPath.slice(best.folder.length + 1) };
  }

  async listDir(abs: string): Promise<WalkedEntry[] | null> {
    const repoPath = this.inRepository(abs);
    if (repoPath === null) return this.disk.listDir(abs);
    const at = this.spaceAt(repoPath);
    if (at) {
      const entries = await at.space.list(at.inside);
      if (entries === null) return null;
      return entries.map((entry) => (entry.folder ? folderEntry(entry.name) : fileEntry(entry.name))).sort((a, b) => comparePathComponents(a.name, b.name));
    }
    // Above the spaces: the working copy's listing, with each folder that leads to a space.
    const listed = (await this.disk.listDir(abs)) ?? [];
    const names = new Set(listed.map((entry) => entry.name));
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

  /** A `.bevelignore` is read where its folder is listed from. */
  private async readTextFile(abs: string): Promise<string> {
    const repoPath = this.inRepository(abs);
    const at = repoPath === null ? null : this.spaceAt(repoPath);
    if (!at) return this.disk.readTextFile(abs);
    const text = await at.space.text(at.inside);
    if (text === null) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${abs}'`), { code: 'ENOENT' });
    return text;
  }

  walk(root: string, options: TreeWalkOptions, listeners: readonly WalkListener[]): Promise<WalkResult> {
    return walkTree(this, BevelIgnoreStack.empty((file) => this.readTextFile(file)), root, options, listeners);
  }

  walkKb(root: string, listeners: readonly WalkListener[], options: Omit<TreeWalkOptions, 'skip'> = {}): Promise<WalkResult> {
    return this.walk(root, { ...options, skip: (entry) => isSkippedEntry(entry.name) }, listeners);
  }

  walkFiles(root: string, match: (basename: string) => boolean, opts: { strict?: boolean } = {}): Promise<string[]> {
    return walkFiles(this, root, match, opts);
  }
}
