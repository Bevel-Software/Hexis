import type { DbExecutor } from '../database/index.js';
import { FOLDER_NODE_KIND, fileNodeInput } from '../node-projection/index.js';
import {
  NodeRefusedError,
  assertNodePath,
  type INodeStore,
  type INodeVersionStore,
  type NodeRecord,
} from '../nodes/index.js';

/**
 * The files of a space kept in the database only (D33): a personal space.
 *
 * Such a space has no repository. Each file is a node, shaped as the node of
 * a file read from a repository is (`fileNodeInput`), so whatever reads
 * nodes reads these the same. There are no branches, no drafts and no change
 * requests: a change applies at once. What a file was before a change is
 * kept as a version (`node_versions`), and a removed file stays recoverable
 * with its versions until they are pruned (D60).
 *
 * Text only. A binary file needs object storage, which a deployment may not
 * have (D52): the caller refuses it before it gets here.
 *
 * Who may read or change a space is the caller's to have asked: this is the
 * storage, and it trusts its caller.
 */

/** Text above this is refused: the same limit a node keeps of a repository file. */
export const SPACE_FILE_MAX_BYTES = 4 * 1024 * 1024;

const PAGE = 500;

export interface SpaceFilesDeps {
  nodes: INodeStore;
  versions: INodeVersionStore;
  /** Run `fn` in one database transaction. */
  transact: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
  /**
   * Told after a change has been saved: the space, and the paths written,
   * moved or removed (a folder stands for everything in it). For whoever
   * keeps something read from these files. Absent: nobody is told.
   */
  onChanged?: (spaceId: string, paths: readonly string[]) => void;
}

export interface SpaceFileWrite {
  /** No file was at the path. */
  readonly created: boolean;
  /** The text differs from what the file held. True for a new file. */
  readonly changed: boolean;
}

const refuse = (message: string, kind: string, status = 400): never => {
  throw new NodeRefusedError(message, status, kind);
};

/** The folders a path lies in, nearest last: `a/b/c.md` is in `a` and `a/b`. */
function foldersOf(path: string): string[] {
  const out: string[] = [];
  for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) out.push(path.slice(0, at));
  return out;
}

export class SpaceFiles {
  constructor(private readonly deps: SpaceFilesDeps) {}

  /** What is at `path` of the space: a file's node, a folder's, or null. `''` is the space itself and has no node here. */
  async at(spaceId: string, path: string): Promise<NodeRecord | null> {
    return path === '' ? null : this.deps.nodes.byPath(spaceId, path);
  }

  /** The files and folders directly in `folder` (`''`: the top of the space), by path. */
  async list(spaceId: string, folder: string): Promise<NodeRecord[]> {
    return this.pages(spaceId, folder, false);
  }

  /** Every file below `folder`, folders left out, by path. */
  async filesBelow(spaceId: string, folder: string): Promise<NodeRecord[]> {
    return (await this.pages(spaceId, folder, true)).filter((node) => node.kind !== FOLDER_NODE_KIND);
  }

  private async pages(spaceId: string, folder: string, recursive: boolean, tx?: DbExecutor): Promise<NodeRecord[]> {
    const out: NodeRecord[] = [];
    for (let after: string | undefined; ; ) {
      const page = await this.deps.nodes.listUnder(spaceId, folder, { recursive, limit: PAGE, after }, tx);
      out.push(...page.nodes);
      if (page.next === null) return out;
      after = page.next;
    }
  }

  /**
   * Make the file at `path` hold `content`. The folders it lies in are made
   * when they are not there. What the file held before is kept as a version.
   */
  async write(spaceId: string, path: string, content: string, by: string | null): Promise<SpaceFileWrite> {
    assertNodePath(path);
    const size = Buffer.byteLength(content, 'utf-8');
    if (size > SPACE_FILE_MAX_BYTES) refuse(`"${path}" is larger than ${SPACE_FILE_MAX_BYTES / (1024 * 1024)} MiB.`, 'space-file-too-large', 413);
    if (content.includes('\0')) refuse(`"${path}" is not text: it holds a NUL character.`, 'space-file-not-text');
    const written = await this.deps.transact(async (tx) => {
      const before = await this.deps.nodes.byPath(spaceId, path, tx);
      if (before?.kind === FOLDER_NODE_KIND) refuse(`"${path}" is a folder.`, 'space-path-is-folder', 409);
      await this.ensureFolders(spaceId, path, by, tx);
      const input = { ...fileNodeInput(spaceId, path, content), sizeBytes: size, updatedBy: by };
      let result;
      try {
        // A savepoint, so a refused id leaves the transaction usable.
        result = await tx.transaction((inner) => this.deps.nodes.upsertFile(input, inner));
      } catch (err) {
        if (!(err instanceof NodeRefusedError) || !input.publicId) throw err;
        // The id is another node's: the file is kept without it, as a repository file is.
        result = await this.deps.nodes.upsertFile(
          { ...input, publicId: null, meta: { ...input.meta, idTakenByAnotherNode: input.publicId } },
          tx,
        );
      }
      if (before && result.contentChanged) await this.keepVersion(before, false, tx);
      return { created: result.created, changed: result.contentChanged };
    });
    if (written.changed) this.deps.onChanged?.(spaceId, [path]);
    return written;
  }

  /** Make the folder at `path`, and the folders it lies in. Does nothing when it is there. */
  async makeFolder(spaceId: string, path: string, by: string | null): Promise<void> {
    assertNodePath(path);
    await this.deps.transact((tx) => this.ensureFolders(spaceId, `${path}/x`, by, tx));
  }

  /**
   * Remove the file at `path`, or the folder there with everything in it.
   * Each removed file keeps a last version, so it can be brought back.
   * Answers how many files went.
   */
  async remove(spaceId: string, path: string): Promise<number> {
    assertNodePath(path);
    const removed = await this.removeAt(spaceId, path);
    if (removed > 0) this.deps.onChanged?.(spaceId, [path]);
    return removed;
  }

  private removeAt(spaceId: string, path: string): Promise<number> {
    return this.deps.transact(async (tx) => {
      const node = await this.deps.nodes.byPath(spaceId, path, tx);
      if (!node) return 0;
      if (node.kind !== FOLDER_NODE_KIND) {
        await this.keepVersion(node, true, tx);
        await this.deps.nodes.softDelete(node.id, tx);
        return 1;
      }
      const below = (await this.pages(spaceId, path, true, tx)).filter((inside) => inside.kind !== FOLDER_NODE_KIND);
      for (const file of below) await this.keepVersion(file, true, tx);
      // The folder's own node goes with what is below it.
      await this.deps.nodes.softDeleteUnder(spaceId, path, tx);
      return below.length;
    });
  }

  /**
   * Move a file, or a folder with everything in it, to `toPath`. Refused when
   * something is already there. A file keeps its node, and so its versions.
   */
  async move(spaceId: string, fromPath: string, toPath: string, by: string | null): Promise<void> {
    assertNodePath(fromPath);
    assertNodePath(toPath);
    await this.deps.transact(async (tx) => {
      const node = await this.deps.nodes.byPath(spaceId, fromPath, tx);
      if (!node) refuse(`Nothing is at "${fromPath}".`, 'space-path-missing', 404);
      if (toPath === fromPath || toPath.startsWith(`${fromPath}/`)) refuse('A folder cannot be moved into itself.', 'space-move-into-itself');
      if (await this.deps.nodes.byPath(spaceId, toPath, tx)) refuse(`"${toPath}" already exists.`, 'space-path-taken', 409);
      await this.ensureFolders(spaceId, toPath, by, tx);
      await this.deps.nodes.move(spaceId, fromPath, toPath, tx);
      if (node!.kind === FOLDER_NODE_KIND) {
        await this.deps.nodes.update(node!.id, { name: toPath.slice(toPath.lastIndexOf('/') + 1), updatedBy: by }, tx);
        return;
      }
      // Its name says what kind of file it is: read again under the new one.
      await this.deps.nodes.upsertFile({ ...fileNodeInput(spaceId, toPath, node!.content), sizeBytes: node!.sizeBytes, updatedBy: by }, tx);
    });
    this.deps.onChanged?.(spaceId, [fromPath, toPath]);
  }

  /** Give every folder `path` lies in its node. Refuses a file standing where a folder is needed. */
  private async ensureFolders(spaceId: string, path: string, by: string | null, tx: DbExecutor): Promise<void> {
    for (const folder of foldersOf(path)) {
      const there = await this.deps.nodes.byPath(spaceId, folder, tx);
      if (there?.kind === FOLDER_NODE_KIND) continue;
      if (there) refuse(`"${folder}" is a file, not a folder.`, 'space-path-is-file', 409);
      await this.deps.nodes.upsertFile(
        { spaceId, path: folder, kind: FOLDER_NODE_KIND, name: folder.slice(folder.lastIndexOf('/') + 1), updatedBy: by },
        tx,
      );
    }
  }

  /** Keep what `node` is now as a version: before a change of its text, or as the last one of a removed file. */
  private async keepVersion(node: NodeRecord, deleted: boolean, tx: DbExecutor): Promise<void> {
    await this.deps.versions.record(
      node.id,
      { version: node.version, name: node.name, content: node.content, meta: node.meta, deleted, savedBy: node.updatedBy },
      tx,
    );
  }
}
