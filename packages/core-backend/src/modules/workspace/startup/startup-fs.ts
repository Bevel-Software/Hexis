import type {
  EntryStat,
  IFsProbe,
  ITreeWalker,
  TreeWalkOptions,
  WalkListener,
  WalkResult,
  WalkedEntry,
} from '../../../shared/fs.contract.js';
import type { StoreTree } from './store-tree.js';

/**
 * The disk the startup phase's steps read every branch through.
 *
 * A step reads a branch below the folder its handle's `repoDir()` names. For
 * a branch with a checkout, that is the checkout, and this answers from the
 * disk exactly as the disk would. For a draft with none, the runner serves it
 * from the repository (`StoreTree`) under a root no folder is at, and
 * registers that root here: a read below it is answered from the tree, so the
 * step reads the draft without a checkout being made for it.
 *
 * Steps are given this in place of the plain disk, and must read the branches
 * they are handed through it and through nothing else: a read past it (node's
 * `fs` on a path below a served root) finds no folder, and a step would take
 * that for an empty branch.
 */
export class StartupFs implements IFsProbe, ITreeWalker {
  private readonly served: StoreTree[] = [];

  constructor(private readonly disk: IFsProbe & ITreeWalker) {}

  /** Answer every read below `tree.root` from `tree`, until it is released. */
  serve(tree: StoreTree): void {
    this.served.push(tree);
  }

  /** Stop answering from `tree`: the phase that served it is over. */
  release(tree: StoreTree): void {
    const at = this.served.indexOf(tree);
    if (at >= 0) this.served.splice(at, 1);
  }

  private source(p: string): IFsProbe & ITreeWalker {
    return this.served.find((tree) => tree.holds(p)) ?? this.disk;
  }

  exists(p: string): Promise<boolean> {
    return this.source(p).exists(p);
  }
  statOrNull(p: string): Promise<EntryStat | null> {
    return this.source(p).statOrNull(p);
  }
  lstatOrNull(p: string): Promise<EntryStat | null> {
    return this.source(p).lstatOrNull(p);
  }
  isDirectory(p: string): Promise<boolean> {
    return this.source(p).isDirectory(p);
  }
  listDir(p: string): Promise<WalkedEntry[] | null> {
    return this.source(p).listDir(p);
  }
  readJsonObject(p: string): Promise<Record<string, unknown> | null> {
    return this.source(p).readJsonObject(p);
  }
  readTextFile(p: string): Promise<string> {
    return this.source(p).readTextFile(p);
  }
  freeBytes(p: string): Promise<number | null> {
    return this.source(p).freeBytes(p);
  }
  walk(root: string, options: TreeWalkOptions, listeners: readonly WalkListener[]): Promise<WalkResult> {
    return this.source(root).walk(root, options, listeners);
  }
  walkKb(root: string, listeners: readonly WalkListener[], options?: Omit<TreeWalkOptions, 'skip'>): Promise<WalkResult> {
    return this.source(root).walkKb(root, listeners, options);
  }
  walkFiles(root: string, match: (basename: string) => boolean, opts?: { strict?: boolean }): Promise<string[]> {
    return this.source(root).walkFiles(root, match, opts);
  }
}
