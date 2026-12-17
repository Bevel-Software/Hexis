import fs from 'node:fs/promises';
import path from 'node:path';
import { isAbsence } from '../../shared/fs.contract.js';
import { OTHER_REPOSITORIES_DIR, repositoryDirOf } from '../../shared/repository-dirs.js';
import { PRIMARY_REPOSITORY_KEY, isRepositoryKey, repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';

/** The folders a repository beside the first has on this deployment's disk. */
export interface IRepositoryFolders {
  /**
   * Remove everything the repository with this key has on disk: its local
   * store, its working copies and what is kept beside them per branch, and
   * the repository itself when Hexis keeps it. Does nothing for what is not
   * there. Throws for the first repository and for anything that is not a
   * repository key.
   */
  remove(repositoryKey: string): Promise<void>;
}

export interface RepositoryFoldersOptions {
  /** The folder of the first repository's local store. Every other repository's store is found from it (`repositoryDirOf`). */
  primaryRepositoryDir: string;
  /**
   * The folders that hold one folder per branch, named by the workspace id:
   * the working copies root, and the root of what is kept beside them.
   */
  perBranchRoots: readonly string[];
  /** The folder that holds, by key, each repository Hexis keeps for a space. */
  managedRoot: string;
  /** Told the workspace id of each per-branch folder that went, so whoever remembers a working copy forgets it. */
  forgotten?: (workspaceId: string) => void;
}

/**
 * The folders of a repository on this deployment's disk, removed together.
 *
 * Every path is made from the key and nothing else: the key is checked
 * first, and each folder must sit directly in the folder it is expected in,
 * under the name the key gives it. The first repository has no folder here.
 */
export class RepositoryFolders implements IRepositoryFolders {
  constructor(private readonly opts: RepositoryFoldersOptions) {}

  async remove(repositoryKey: string): Promise<void> {
    if (!isRepositoryKey(repositoryKey) || repositoryKey === PRIMARY_REPOSITORY_KEY) {
      throw new Error(`refusing to remove the folders of "${repositoryKey}": it is not the key of a repository beside the first`);
    }
    // The local store: `…/.kb-repositories/<key>`, which holds `<kb folder>.git`.
    const store = path.dirname(repositoryDirOf(this.opts.primaryRepositoryDir, repositoryKey));
    if (path.basename(path.dirname(store)) !== OTHER_REPOSITORIES_DIR) {
      throw new Error(`refusing to remove "${store}": it is not a folder of the other repositories`);
    }
    const targets = [childOf(path.dirname(store), repositoryKey), childOf(this.opts.managedRoot, repositoryKey)];
    const perBranch: Array<{ dir: string; workspaceId: string }> = [];
    for (const root of this.opts.perBranchRoots) {
      for (const name of await namesIn(root)) {
        // A workspace id of this repository starts with `~<key>~`, which no other folder's name can.
        if (!name.startsWith('~') || repositoryKeyOfWorkspaceId(name) !== repositoryKey) continue;
        perBranch.push({ dir: childOf(root, name), workspaceId: name });
      }
    }
    for (const { dir, workspaceId } of perBranch) {
      await removeFolder(dir);
      this.opts.forgotten?.(workspaceId);
    }
    for (const dir of targets) await removeFolder(dir);
  }
}

/** The folder `name` directly in `root`; throws for a name that would lead anywhere else. */
function childOf(root: string, name: string): string {
  const parent = path.resolve(root);
  const dir = path.resolve(parent, name);
  if (path.dirname(dir) !== parent || path.basename(dir) !== name) {
    throw new Error(`refusing to remove "${name}" under "${root}": it does not name a folder directly in it`);
  }
  return dir;
}

async function namesIn(root: string): Promise<string[]> {
  try {
    return (await fs.readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (err) {
    if (isAbsence(err)) return [];
    throw err;
  }
}

async function removeFolder(dir: string): Promise<void> {
  // Retried: on Windows a file a git process just let go of is not free at once.
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
