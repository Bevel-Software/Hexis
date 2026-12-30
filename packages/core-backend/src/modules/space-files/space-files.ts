import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { FOLDER_PLACEHOLDER, isFolderPlaceholder, setFrontmatterField } from '@bevel-software/platform-shared';
import type { ChangeAuthor, ChangeQueueItem, IChangeQueue } from '../change-queue/index.js';
import { gitBlobIdOf } from '../../shared/git-blob-id.js';
import type { DbExecutor } from '../database/index.js';
import { namedBy, placeFor, storedFileAddress, storedFileOf, storedFileText, type FileStorage, type StoredFile } from '../file-storage/index.js';
import { FOLDER_NODE_KIND, fileNodeInput, withItsId } from '../node-projection/index.js';
import {
  NodeRefusedError,
  assertNodePath,
  type INodeStore,
  type INodeVersionStore,
  type NodeOutline,
  type NodeRecord,
} from '../nodes/index.js';

/**
 * What a space holds on its default branch, and the one way to change it
 * (D16, D21; build note 22).
 *
 * Each file is a node (`fileNodeInput`), and the node is the truth: a change
 * applies at once, to the nodes, in one transaction. What a file was before
 * a change is kept as a version (`node_versions`), and a removed file stays
 * recoverable with its versions until they are pruned (D60).
 *
 * A space kept in the database only (D33) has nothing else. For a space in
 * a repository, the same transaction queues the change for git
 * (`change_queue`, one entry for the whole change, D57): the runner commits
 * and pushes it in the order the changes were made (`ChangeRunner`). Git
 * follows; nothing here waits for it. A draft is a git branch and is not
 * described here (D20).
 *
 * A node keeps a file's text. A file that is not text (a document, an image)
 * stays in git when it is not too large (D29, D51): its bytes go into the
 * repository's objects, the node names them (`blobId`), and the queue's
 * entry carries that name (`writeBytes`). A space kept in the database has
 * no repository to put them in, and refuses such a file (D52), unless the
 * deployment has a file storage: then every file `placeFor` puts there goes
 * to its bucket, in either kind of space, and the node keeps its address
 * (`storageUrl`, D15).
 *
 * Who may read or change a space is the caller's to have asked: this is the
 * storage, and it trusts its caller.
 */

/** Text above this is refused: the same limit a node keeps of a repository file. */
export const SPACE_FILE_MAX_BYTES = 4 * 1024 * 1024;

/** The git blob id of what a node holds; null when there is no file. */
function blobIdOfNode(node: { content: string | null; blobId: string | null } | null): string | null {
  if (!node) return null;
  return node.content !== null ? gitBlobIdOf(node.content) : node.blobId;
}

/** A file that is not text is refused above this (D51): the upload ceiling. */
export const SPACE_BINARY_MAX_BYTES = 50 * 1024 * 1024;

/** The text the bytes are, when a node can keep them as text: valid UTF-8 with no NUL, within the text limit. */
function asText(bytes: Uint8Array): string | null {
  if (bytes.byteLength > SPACE_FILE_MAX_BYTES || bytes.includes(0)) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    // Only when the text gives the same bytes back: git must not see a change the person did not make.
    return Buffer.from(text, 'utf-8').equals(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)) ? text : null;
  } catch {
    return null;
  }
}

const PAGE = 500;

/** A clashing id is numbered up to here; past it the write is refused. */
const MAX_ID_NUMBER = 1000;

export interface SpaceFilesDeps {
  nodes: INodeStore;
  versions: INodeVersionStore;
  /** Run `fn` in one database transaction. */
  transact: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
  /**
   * Told after a change has been saved: the space, and the paths written,
   * moved or removed (a folder stands for everything in it). For whoever
   * keeps something read from these files. `placesChanged`: a file or folder
   * went, moved or came back, so a path may lead to another file now, or to
   * none. Absent: nobody is told.
   */
  onChanged?: (spaceId: string, paths: readonly string[], placesChanged: boolean) => void;
  /**
   * Where the default branch of a space is kept in git, or null for a space
   * kept in the database. Absent: every space is kept in the database.
   */
  repositoryOf?: (spaceId: string) => SpaceRepository | null;
  /** The queue a change to a space in a repository is put on. Needed with `repositoryOf`. */
  queue?: Pick<IChangeQueue, 'enqueue'>;
  /** Told after a change was queued for this workspace, so the runner takes it now. */
  queued?: (workspaceId: string) => void;
  /**
   * Put bytes into the objects of the space's repository; answers their git
   * blob id, the same for the same bytes. Needed with `repositoryOf` for a
   * file that is not text.
   */
  keepBytes?: (at: SpaceRepository, bytes: Buffer) => Promise<string>;
  /** The deployment's file storage, when it has one: where each file `placeFor` puts there goes instead of git (D15, D23). */
  storage?: FileStorage | null;
}

/** Where a space's default branch is kept in git. */
export interface SpaceRepository {
  /** The workspace of the repository's default branch: the queue the change goes on. */
  readonly workspaceId: string;
  readonly repositoryId: string | null;
  /** The default branch, as a branch reference. */
  readonly branch: string;
  /** The folder of the repository the space shows; `''` for the whole repository. */
  readonly folder: string;
}

/** What a write expects to find, checked with the write: nothing at the path, or the text the caller last read. */
export interface WriteExpectation {
  readonly absent?: boolean;
  readonly content?: string;
}

/** Who makes a change, and what its commit says. Needed for a space in a repository. */
export interface ChangeBy {
  readonly author: ChangeAuthor;
  /** The person behind the author, when the author is a bot. */
  readonly madeBy?: ChangeAuthor;
  /** The commit's message. Left out: one is formed from the paths. */
  readonly message?: string;
}

export interface SpaceFileWrite {
  /** No file was at the path. */
  readonly created: boolean;
  /** The text differs from what the file held. True for a new file. */
  readonly changed: boolean;
}

/** A change that groups several (`SpaceFiles.change`): its transaction, and what it has gathered for the queue. */
interface OpenChange {
  readonly spaceId: string;
  readonly as: ChangeBy | undefined;
  tx: DbExecutor | null;
  readonly items: ChangeQueueItem[];
  readonly paths: string[];
  /** Something in it went, moved or came back (`onChanged`). */
  placesChanged: boolean;
}

const refuse = (message: string, kind: string, status = 400): never => {
  throw new NodeRefusedError(message, status, kind);
};

/** Why a space kept in the database takes no file that is not text (D52): said the same for an upload and for a copy. */
export const needsFileStorage = (path: string): string =>
  `"${path}" cannot be saved in this space: it is not text, and this space has no git repository. An S3 bucket must be configured for this deployment to keep such files here.`;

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
    // Inside a grouped change, what that change has done so far is what is there.
    return path === '' ? null : this.deps.nodes.byPath(spaceId, path, this.open.getStore()?.tx ?? undefined);
  }

  /**
   * The files and folders directly in `folder` (`''`: the top of the space),
   * by path. The file that keeps an empty folder in git is never content and
   * is left out, here and in `filesBelow`.
   */
  async list(spaceId: string, folder: string): Promise<NodeRecord[]> {
    return (await this.pages(spaceId, folder, false)).filter((node) => !isFolderPlaceholder(node.name));
  }

  /**
   * What is in `folder`, named and not read: in one query, and without any
   * text. `recursive`: everything below it, else only what is directly in it.
   */
  async outline(spaceId: string, folder: string, recursive: boolean): Promise<NodeOutline[]> {
    const found = await this.deps.nodes.outlineUnder(spaceId, folder, { recursive }, this.open.getStore()?.tx ?? undefined);
    return found.filter((node) => !isFolderPlaceholder(node.name));
  }

  /** Every file below `folder`, folders left out, by path. */
  async filesBelow(spaceId: string, folder: string): Promise<NodeRecord[]> {
    return (await this.pages(spaceId, folder, true)).filter((node) => node.kind !== FOLDER_NODE_KIND && !isFolderPlaceholder(node.name));
  }

  private async pages(spaceId: string, folder: string, recursive: boolean, tx?: DbExecutor): Promise<NodeRecord[]> {
    const out: NodeRecord[] = [];
    for (let after: string | undefined; ; ) {
      const page = await this.deps.nodes.listUnder(spaceId, folder, { recursive, limit: PAGE, after }, tx ?? this.open.getStore()?.tx ?? undefined);
      out.push(...page.nodes);
      if (page.next === null) return out;
      after = page.next;
    }
  }

  /**
   * Make the file at `path` hold `content`. The folders it lies in are made
   * when they are not there. What the file held before is kept as a version.
   */
  async write(spaceId: string, path: string, text: string, by: string | null, as?: ChangeBy, expect?: WriteExpectation): Promise<SpaceFileWrite> {
    return (await this.writeMany(spaceId, [{ path, content: text, ...(expect ? { expect } : {}) }], by, as))[0]!;
  }

  /**
   * Write several files as ONE change (D57): together or not at all, and for
   * a space in a repository one queue entry, so one commit. Answers one
   * result per file, in the order given. A later file at the path of an
   * earlier one is the one that stays.
   */
  async writeMany(
    spaceId: string,
    files: ReadonlyArray<{
      path: string;
      content: string;
      expect?: WriteExpectation;
      /** The file is moving here from another place, which is removed next: the id it carries stays its own. */
      moved?: boolean;
    }>,
    by: string | null,
    as?: ChangeBy,
  ): Promise<SpaceFileWrite[]> {
    const texts = files.map(({ path, content: text, expect, moved }) => {
      assertNodePath(path);
      // The limit is on what the caller sent: the id added below is the platform's, and must not turn a page within the limit away.
      if (Buffer.byteLength(text, 'utf-8') > SPACE_FILE_MAX_BYTES) refuse(`"${path}" is larger than ${SPACE_FILE_MAX_BYTES / (1024 * 1024)} MiB.`, 'space-file-too-large', 413);
      if (text.includes('\0')) refuse(`"${path}" is not text: it holds a NUL character.`, 'space-file-not-text');
      // Only a save of the file itself puts an address there: one written by hand could name a file its writer may not read.
      if (storedFileOf(text)) refuse(`"${path}" would hold the address of a stored file, which only Hexis writes. Copy the file itself.`, 'space-file-is-address');
      // A Markdown file carries its id from its first save (D87), so no commit of its own follows to give it one.
      const content = withItsId(path, text);
      return { path, content, size: Buffer.byteLength(content, 'utf-8'), expect, moved };
    });
    const kept = this.keptIn(spaceId, as);
    const written = await this.changing(kept, async (tx) => {
      const results: SpaceFileWrite[] = [];
      const items: ChangeQueueItem[] = [];
      for (const text of texts) {
        const { path } = text;
        let { content, size } = text;
        const before = await this.deps.nodes.byPath(spaceId, path, tx);
        if (before?.kind === FOLDER_NODE_KIND) refuse(`"${path}" is a folder.`, 'space-path-is-folder', 409);
        // Judged here, in the transaction and in the order of changes: what
        // the caller last saw is what is there now, or nothing is written.
        if (text.expect?.absent && before) refuse(`"${path}" already exists.`, 'space-file-exists', 409);
        if (text.expect?.content !== undefined && (before?.content ?? '') !== text.expect.content) {
          refuse(`"${path}" changed since it was read.`, 'space-file-stale', 409);
        }
        await this.ensureFolders(spaceId, path, by, tx);
        let input = { ...fileNodeInput(spaceId, path, content), sizeBytes: size, updatedBy: by };
        let result;
        try {
          // A savepoint, so a refused id leaves the transaction usable.
          result = await tx.transaction((inner) => this.deps.nodes.upsertFile(input, inner));
        } catch (err) {
          if (!(err instanceof NodeRefusedError) || !input.publicId) throw err;
          // The id is another node's (a copy carries its source's): this file
          // takes the id with the next free number, written into its text (D79).
          const taken = input.publicId;
          // A file that is moving here from another place brings its id: the
          // node that still holds it, at the place it is leaving, gives it up.
          if (text.moved) {
            const holder = await this.deps.nodes.byPublicId(taken, tx);
            if (holder && holder.publicId === taken) {
              await this.deps.nodes.update(holder.id, { publicId: null }, tx);
              result = await this.deps.nodes.upsertFile(input, tx);
            }
          }
          // The file's own numbered id first: saved again without it, it keeps it.
          const mine = before?.publicId ?? null;
          const own = mine !== null && mine.startsWith(taken) && /^\d+$/.test(mine.slice(taken.length)) ? mine : null;
          for (let n = own ? 1 : 2; n <= MAX_ID_NUMBER && result === undefined; n++) {
            const candidate = n === 1 ? own! : `${taken}${n}`;
            if (n > 1 && (await this.deps.nodes.byPublicId(candidate, tx)) !== null) continue;
            const text = setFrontmatterField(content, 'id', candidate);
            const bytes = Buffer.byteLength(text, 'utf-8');
            const tried = { ...fileNodeInput(spaceId, path, text), sizeBytes: bytes, updatedBy: by };
            try {
              // A savepoint: a writer under another lock may take the same number first; then the next one.
              result = await tx.transaction((inner) => this.deps.nodes.upsertFile(tried, inner));
            } catch (again) {
              if (again instanceof NodeRefusedError) continue;
              throw again;
            }
            [content, size, input] = [text, bytes, tried];
          }
          if (result === undefined) throw err;
        }
        // Changed is said of the TEXT. The node also differs when git gave it
        // a blob id this write does not carry, and that is no change to commit.
        const changed = before === null || before.content !== content;
        if (before && changed) await this.keepVersion(before, false, tx);
        // What the write replaced, as git names it: the runner compares it with
        // what the branch holds when the entry's turn comes, so a change that
        // reached git meanwhile (a merge, a pull) is merged with, not written over.
        if (changed) items.push({ operation: 'write', path, content, nodeId: result.node.id, ...(kept ? { baseBlobId: blobIdOfNode(before) } : {}) });
        results.push({ created: result.created, changed });
      }
      const only = items.length === 1 ? results.find((result) => result.changed)! : null;
      await this.queue(kept, items, only ? `${only.created ? 'Add' : 'Update'} ${items[0]!.path}` : `Update ${items.length} files`, tx);
      return results;
    });
    const changed = texts.filter((_, i) => written[i]!.changed).map((file) => file.path);
    if (changed.length > 0) this.told(spaceId, kept, changed);
    return written;
  }

  /**
   * Make the file at `path` hold `bytes`, whatever they are. Its name and
   * size say whether the bucket keeps it (`placeFor`). In the space, bytes
   * that are text are written as text (`write`), so the node keeps them and a
   * Markdown file gets its id. Anything else stays in git (D29): the bytes go
   * into the repository's objects and the node names them. Refused in a space
   * kept in the database (D52), and above the size limit (D51).
   *
   * One more: the address of a file `apply_file_upload` finished in the
   * bucket, given as the content it made for this write (`namingContent`).
   * The node then names that file. An address in any other content is one a
   * caller wrote, and is refused.
   */
  async writeBytes(spaceId: string, path: string, bytes: Uint8Array, by: string | null, as?: ChangeBy): Promise<SpaceFileWrite> {
    assertNodePath(path);
    const storage = this.deps.storage ?? null;
    const kept = this.keptIn(spaceId, as);
    const named = namedBy(bytes);
    // Written by hand, finished for another space, or by a storage this deployment no longer has.
    if (named ? !storage?.isOf(spaceId, named) : storedFileOf(bytes)) {
      refuse(`"${path}" would hold the address of a stored file, which only Hexis writes. Copy the file itself.`, 'space-file-is-address');
    }
    if (named) return this.writeStored(storage!, spaceId, path, async () => named, by, kept);
    const inBucket = placeFor(storage, path, bytes.byteLength, kept === null ? SPACE_FILE_MAX_BYTES : undefined) === 'bucket';
    const text = inBucket ? null : asText(bytes);
    if (text !== null) return this.write(spaceId, path, text, by, as);
    if (kept === null && !storage) refuse(needsFileStorage(path), 'space-needs-file-storage');
    // The limit of one file: the object storage's own for a file it takes, git's (D51) for one git keeps.
    const most = inBucket ? storage!.maxBytes : SPACE_BINARY_MAX_BYTES;
    if (bytes.byteLength > most) {
      refuse(`"${path}" is larger than ${Number((most / (1024 * 1024)).toFixed(2))} MB, the most one file may be.`, 'space-file-too-large', 413);
    }
    if (inBucket) {
      const held = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return this.writeStored(storage!, spaceId, path, (replaces) => storage!.keep(spaceId, held, replaces, true), by, kept);
    }
    if (kept === null) {
      return refuse(`"${path}" is named as text and is not text in UTF-8, the only text this space keeps. Save it as UTF-8.`, 'space-file-not-text');
    }
    if (!this.deps.keepBytes) throw new Error(`a file that is not text is kept in the repository of the space ${spaceId}, and needs its objects`);
    // Before the transaction: the bytes are in the repository before anything names them.
    const blobId = await this.deps.keepBytes(kept.at, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const written = await this.changing(kept, async (tx) => {
      const before = await this.deps.nodes.byPath(spaceId, path, tx);
      if (before?.kind === FOLDER_NODE_KIND) refuse(`"${path}" is a folder.`, 'space-path-is-folder', 409);
      await this.ensureFolders(spaceId, path, by, tx);
      const changed = before === null || before.content !== null || before.blobId !== blobId;
      if (!changed) return { created: false, changed };
      // What a text file held is kept as a version; a file that was not text has its earlier bytes in git's history.
      if (before && before.content !== null) await this.keepVersion(before, false, tx);
      const result = await this.deps.nodes.upsertFile(
        { ...fileNodeInput(spaceId, path, null), blobId, sizeBytes: bytes.byteLength, updatedBy: by },
        tx,
      );
      await this.queue(kept, [{ operation: 'write', path, blobId, nodeId: result.node.id }], `${result.created ? 'Add' : 'Update'} ${path}`, tx);
      return { created: result.created, changed };
    });
    if (written.changed) this.told(spaceId, kept, [path]);
    return written;
  }

  /**
   * `writeBytes` of a file the file storage takes (D15, D23): the bytes go
   * to the bucket, and the node keeps their address. In a space kept in a
   * repository git is given the address as the file's one line, so the
   * repository never holds the bytes. `keep` puts them there, told the
   * stored file the path holds now, or answers the file they already are.
   */
  private async writeStored(
    storage: FileStorage,
    spaceId: string,
    path: string,
    keep: (replaces: StoredFile | null) => Promise<StoredFile>,
    by: string | null,
    kept: { at: SpaceRepository; as: ChangeBy } | null,
  ): Promise<SpaceFileWrite> {
    const now = await this.at(spaceId, path);
    if (now?.kind === FOLDER_NODE_KIND) refuse(`"${path}" is a folder.`, 'space-path-is-folder', 409);
    // Before the transaction: the bytes are in the bucket before anything names them.
    const file = await keep(storedFileOf(now?.storageUrl));
    const address = storedFileAddress(file);
    const line = storedFileText(file);
    // Whether the bytes were put now. Not put: they are the ones the file held when this write began.
    const put = now?.storageUrl !== address;
    const written = await this.changing(kept, async (tx) => {
      const before = await this.deps.nodes.byPath(spaceId, path, tx);
      if (before?.kind === FOLDER_NODE_KIND) refuse(`"${path}" is a folder.`, 'space-path-is-folder', 409);
      await this.ensureFolders(spaceId, path, by, tx);
      if (before !== null && before.storageUrl === address) return { created: false, changed: false, replaced: null };
      // Another write replaced the file meanwhile, and its object may be gone with it.
      if (!put) refuse(`"${path}" changed since it was read.`, 'space-file-stale', 409);
      const replaced = storedFileOf(before?.storageUrl);
      // Its text, or the address of an earlier state the bucket still holds (`keepVersion`).
      if (before && (before.content !== null || (replaced !== null && replaced.version !== null))) await this.keepVersion(before, false, tx);
      const result = await this.deps.nodes.upsertFile(
        {
          ...fileNodeInput(spaceId, path, null),
          storageUrl: address,
          blobId: kept ? gitBlobIdOf(line) : null,
          sizeBytes: file.size,
          updatedBy: by,
        },
        tx,
      );
      await this.queue(
        kept,
        [{ operation: 'write', path, content: line, nodeId: result.node.id, ...(kept ? { baseBlobId: blobIdOfNode(before) } : {}) }],
        `${result.created ? 'Add' : 'Update'} ${path}`,
        tx,
      );
      return { created: result.created, changed: true, replaced };
    }).catch(async (err: unknown) => {
      // Refused or failed: nothing names the object put for it. One with a version stays, as every version does.
      if (put && file.key !== storedFileOf(now?.storageUrl)?.key) await storage.forget(spaceId, file).catch(() => undefined);
      throw err;
    });
    if (written.changed) this.told(spaceId, kept, [path]);
    // In a space kept in the database nothing names what the file held before, so in a bucket that
    // keeps no versions its object goes. In a repository git's history and the drafts made before
    // this save still name it, as they name every earlier state of a file git holds: it stays.
    // Not inside a grouped change, which may still be undone (its replaced objects stay); and
    // never the object the file is in now.
    if (kept === null && written.replaced && written.replaced.key !== file.key && !this.open.getStore()) {
      await storage.forget(spaceId, written.replaced).catch(() => undefined);
    }
    return { created: written.created, changed: written.changed };
  }

  /**
   * Several changes to ONE space as one change (D57): everything `make`
   * does through this object (`write`, `writeMany`, `writeBytes`, `remove`,
   * `move`, `makeFolder`) lands together or not at all, and for a space in a
   * repository it is one queue entry, so one commit, with `message`. The
   * changes inside are made as `as`, whoever they name. What `make` throws
   * undoes all of it.
   */
  async change<T>(spaceId: string, as: ChangeBy | undefined, message: string, make: () => Promise<T>): Promise<T> {
    if (this.open.getStore()) throw new Error('a change to a space is already being made here: one change is not made inside another');
    const kept = this.keptIn(spaceId, as);
    const whole: OpenChange = { spaceId, as, tx: null, items: [], paths: [], placesChanged: false };
    const out = await this.deps.transact(async (tx) => {
      await this.inOrder(kept, tx);
      whole.tx = tx;
      const made = await this.open.run(whole, make);
      whole.tx = null;
      if (kept && whole.items.length > 0) await this.enqueue(kept, whole.items, kept.as.message ?? message, tx);
      return made;
    });
    if (whole.paths.length > 0) {
      this.deps.onChanged?.(spaceId, whole.paths, whole.placesChanged);
      if (kept) this.deps.queued?.(kept.at.workspaceId);
    }
    return out;
  }

  /** The change being made here, when one groups several (`change`). */
  private readonly open = new AsyncLocalStorage<OpenChange>();

  /** Run one change in its transaction, in the order of changes; inside a grouped change, in that change's. */
  private async changing<T>(kept: { at: SpaceRepository } | null, fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    const whole = this.open.getStore();
    if (whole) {
      if (whole.tx === null) throw new Error('the change this was part of is over');
      return fn(whole.tx);
    }
    return this.deps.transact(async (tx) => {
      await this.inOrder(kept, tx);
      return fn(tx);
    });
  }

  /** Where the space is kept in git and who changes it; null for a space kept in the database. */
  private keptIn(spaceId: string, as: ChangeBy | undefined): { at: SpaceRepository; as: ChangeBy } | null {
    const whole = this.open.getStore();
    if (whole && whole.spaceId !== spaceId) throw new Error(`one change is to one space: ${whole.spaceId}, not ${spaceId}`);
    const at = this.deps.repositoryOf?.(spaceId) ?? null;
    if (at === null) return null;
    const who = as ?? whole?.as;
    if (!who || !this.deps.queue) throw new Error(`a change to the space ${spaceId} is committed to its repository, and needs its author and the queue`);
    return { at, as: who };
  }

  /**
   * Changes to one repository's default branch are made one at a time, so
   * the nodes and the queue see them in the same order. Held to the end of
   * the transaction.
   */
  private async inOrder(kept: { at: SpaceRepository } | null, tx: DbExecutor): Promise<void> {
    if (kept) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`change-queue:${kept.at.workspaceId}`}))`);
  }

  /** Queue what was just done to the nodes, for git: one entry, with paths as the repository has them. */
  private async queue(
    kept: { at: SpaceRepository; as: ChangeBy } | null,
    items: readonly ChangeQueueItem[],
    summary: string,
    tx: DbExecutor,
  ): Promise<void> {
    if (!kept || items.length === 0) return;
    // Part of a grouped change: its items join the one entry the whole change queues.
    const whole = this.open.getStore();
    if (whole) {
      whole.items.push(...items);
      return;
    }
    await this.enqueue(kept, items, kept.as.message ?? summary, tx);
  }

  private async enqueue(
    kept: { at: SpaceRepository; as: ChangeBy },
    items: readonly ChangeQueueItem[],
    message: string,
    tx: DbExecutor,
  ): Promise<void> {
    const { at, as } = kept;
    const inRepository = (path: string): string => (at.folder === '' ? path : `${at.folder}/${path}`);
    await this.deps.queue!.enqueue(
      {
        workspaceId: at.workspaceId,
        repositoryId: at.repositoryId,
        branch: at.branch,
        kind: 'save',
        author: as.author,
        ...(as.madeBy ? { madeBy: as.madeBy } : {}),
        message,
        items: items.map((item) => ({ ...item, path: inRepository(item.path), ...(item.newPath ? { newPath: inRepository(item.newPath) } : {}) })),
      },
      tx,
    );
  }

  /** After the transaction: whoever reads these files is told, and the runner is woken. */
  private told(spaceId: string, kept: { at: SpaceRepository } | null, paths: readonly string[], placesChanged = false): void {
    // Part of a grouped change: told once, when the whole change is saved.
    const whole = this.open.getStore();
    if (whole) {
      whole.paths.push(...paths);
      whole.placesChanged ||= placesChanged;
      return;
    }
    this.deps.onChanged?.(spaceId, paths, placesChanged);
    if (kept) this.deps.queued?.(kept.at.workspaceId);
  }

  /**
   * Make the folder at `path`, and the folders it lies in. Does nothing when
   * it is there. A folder exists until someone removes it: in a space in a
   * repository, where git keeps no empty folder, an empty one holds the
   * placeholder file, queued for git like any change.
   */
  async makeFolder(spaceId: string, path: string, by: string | null, as?: ChangeBy): Promise<void> {
    assertNodePath(path);
    const kept = this.keptIn(spaceId, as);
    const made = await this.changing(kept, async (tx) => {
      await this.ensureFolders(spaceId, `${path}/x`, by, tx);
      const items = await this.keepIfEmpty(spaceId, path, kept, by, tx);
      await this.queue(kept, items, `Add ${path}`, tx);
      return items.length > 0;
    });
    if (made) this.told(spaceId, kept, [path]);
  }

  /**
   * The folder at `folder` holds nothing: in a space in a repository it gets
   * the placeholder file, so the folder is still there after git has taken
   * the change that emptied it. Answers the item to queue, or none: a space
   * kept in the database keeps its folder's node and needs nothing, and so
   * does the top of a space.
   */
  private async keepIfEmpty(
    spaceId: string,
    folder: string,
    kept: { at: SpaceRepository } | null,
    by: string | null,
    tx: DbExecutor,
  ): Promise<ChangeQueueItem[]> {
    if (!kept || folder === '') return [];
    if ((await this.deps.nodes.byPath(spaceId, folder, tx))?.kind !== FOLDER_NODE_KIND) return [];
    if ((await this.deps.nodes.listUnder(spaceId, folder, { recursive: false, limit: 1 }, tx)).nodes.length > 0) return [];
    const path = `${folder}/${FOLDER_PLACEHOLDER}`;
    const { node } = await this.deps.nodes.upsertFile({ ...fileNodeInput(spaceId, path, ''), sizeBytes: 0, updatedBy: by }, tx);
    return [{ operation: 'write', path, content: '', nodeId: node.id }];
  }

  /** Whether a file that is not text can be kept in this space: in its repository, or in the object storage. */
  keepsFilesThatAreNotText(spaceId: string): boolean {
    return (this.deps.repositoryOf?.(spaceId) ?? null) !== null || (this.deps.storage ?? null) !== null;
  }

  /**
   * The permanent removal of the file at `path` from the object storage, to
   * run once the file's own removal (`remove`) is saved: every state of it
   * the bucket holds goes, on any branch and in any version, and nothing
   * brings it back. Null when the file is not one the object storage holds.
   * Asked BEFORE the file is removed: afterwards nothing is at the path.
   */
  async permanentRemovalOf(spaceId: string, path: string): Promise<(() => Promise<void>) | null> {
    const storage = this.deps.storage ?? null;
    const file = storedFileOf((await this.at(spaceId, path))?.storageUrl);
    if (!storage || file === null || !storage.canPurge(spaceId, file)) return null;
    return () => storage.purge(spaceId, file);
  }

  /**
   * Remove the file at `path`, or the folder there with everything in it.
   * Each removed file keeps a last version, so it can be brought back.
   * Answers how many files went.
   */
  async remove(spaceId: string, path: string, as?: ChangeBy): Promise<number> {
    assertNodePath(path);
    const kept = this.keptIn(spaceId, as);
    const removed = await this.changing(kept, async (tx) => {
      const node = await this.deps.nodes.byPath(spaceId, path, tx);
      if (!node) return null;
      let gone = 1;
      if (node.kind !== FOLDER_NODE_KIND) {
        await this.keepVersion(node, true, tx);
        await this.deps.nodes.softDelete(node.id, tx);
      } else {
        // The placeholder of an empty folder is no file of the person's: it goes uncounted, and keeps no version.
        const below = (await this.pages(spaceId, path, true, tx)).filter(
          (inside) => inside.kind !== FOLDER_NODE_KIND && !isFolderPlaceholder(inside.name),
        );
        for (const file of below) await this.keepVersion(file, true, tx);
        // The folder's own node goes with what is below it.
        await this.deps.nodes.softDeleteUnder(spaceId, path, tx);
        gone = below.length;
      }
      // The folder it was in stays, though this was the last thing in it.
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      const keep = await this.keepIfEmpty(spaceId, parent, kept, null, tx);
      // One item for a folder too: git removes what is below it.
      await this.queue(kept, [{ operation: 'delete', path, nodeId: node.id }, ...keep], `Delete ${path}`, tx);
      return gone;
    });
    if (removed !== null) this.told(spaceId, kept, [path], true);
    return removed ?? 0;
  }

  /** The files removed from the space that can still be brought back, last removed first (D60). */
  async removed(spaceId: string): Promise<NodeRecord[]> {
    return (await this.deps.nodes.deletedIn(spaceId)).filter((node) => node.kind !== FOLDER_NODE_KIND && !isFolderPlaceholder(node.name));
  }

  /**
   * Bring a removed file back, where it was and with its versions. For a
   * space kept in the database: one kept in a repository has its history
   * there. Refused when something is at its path now. Null when the space
   * has no such removed file.
   */
  async bringBack(spaceId: string, nodeId: string, by: string | null): Promise<NodeRecord | null> {
    if (this.deps.repositoryOf?.(spaceId)) {
      refuse('This space is kept in a repository: a removed file is brought back from its history there.', 'space-kept-in-repository');
    }
    const back = await this.changing(null, async (tx) => {
      const node = (await this.deps.nodes.deletedIn(spaceId, tx)).find((removed) => removed.id === nodeId && removed.kind !== FOLDER_NODE_KIND);
      if (!node || node.path === null) return null;
      if (await this.deps.nodes.byPath(spaceId, node.path, tx)) {
        refuse(`"${node.path}" is taken now. Move or rename what is there, then bring the file back.`, 'space-path-taken', 409);
      }
      await this.ensureFolders(spaceId, node.path, by, tx);
      return this.deps.nodes.restore(node.id, tx);
    });
    if (back?.path) this.told(spaceId, null, [back.path], true);
    return back;
  }

  /**
   * Move a file, or a folder with everything in it, to `toPath`. Refused when
   * something is already there. A file keeps its node, and so its versions.
   */
  async move(spaceId: string, fromPath: string, toPath: string, by: string | null, as?: ChangeBy): Promise<void> {
    assertNodePath(fromPath);
    assertNodePath(toPath);
    const kept = this.keptIn(spaceId, as);
    await this.changing(kept, async (tx) => {
      const node = await this.deps.nodes.byPath(spaceId, fromPath, tx);
      if (!node) refuse(`Nothing is at "${fromPath}".`, 'space-path-missing', 404);
      if (toPath === fromPath || toPath.startsWith(`${fromPath}/`)) refuse('A folder cannot be moved into itself.', 'space-move-into-itself');
      if (await this.deps.nodes.byPath(spaceId, toPath, tx)) refuse(`"${toPath}" already exists.`, 'space-path-taken', 409);
      await this.ensureFolders(spaceId, toPath, by, tx);
      await this.deps.nodes.move(spaceId, fromPath, toPath, tx);
      if (node!.kind === FOLDER_NODE_KIND) {
        await this.deps.nodes.update(node!.id, { name: toPath.slice(toPath.lastIndexOf('/') + 1), updatedBy: by }, tx);
      } else {
        // Its name says what kind of file it is: read again under the new one.
        // A file that is not text keeps the name of its bytes. Whoever saved
        // the text stays its author: the history names them for it.
        await this.deps.nodes.upsertFile(
          {
            ...fileNodeInput(spaceId, toPath, node!.content),
            blobId: node!.blobId,
            mode: node!.mode,
            storageUrl: node!.storageUrl,
            sizeBytes: node!.sizeBytes,
            updatedBy: node!.updatedBy,
          },
          tx,
        );
      }
      // The folder it left stays, though this was the last thing in it.
      const left = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
      const keep = await this.keepIfEmpty(spaceId, left, kept, by, tx);
      await this.queue(kept, [{ operation: 'move', path: fromPath, newPath: toPath, nodeId: node!.id }, ...keep], `Move ${fromPath} to ${toPath}`, tx);
    });
    this.told(spaceId, kept, [fromPath, toPath], true);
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
    // A file the file storage holds is kept by its address, where the bucket keeps that state (it has a version).
    const address = node.content === null && storedFileOf(node.storageUrl)?.version != null ? node.storageUrl : null;
    await this.deps.versions.record(
      node.id,
      { version: node.version, name: node.name, content: node.content ?? address, meta: node.meta, deleted, savedBy: node.updatedBy },
      tx,
    );
  }
}
