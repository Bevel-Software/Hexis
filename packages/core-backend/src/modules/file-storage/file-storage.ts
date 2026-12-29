import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { ObjectLinkAnswer, ObjectStore } from './object-store.contract.js';
import { StoredFileError, storedFileAddress, storedFileOf, type StoredFile } from './stored-file.js';

/** A file that is not text goes to the file storage from this size on, in a space kept in a repository. */
export const DEFAULT_STORED_FILE_MIN_BYTES = 1024 * 1024;
/** The most one file may be, in a deployment with a file storage that names no other limit. */
export const DEFAULT_STORED_FILE_MAX_BYTES = 100 * 1024 * 1024;
/**
 * The most of one stored file that is read into memory: 2,048 MB, what the
 * largest file could be before a file was kept as it arrives (`keepFrom`). A
 * larger one is read by a link the bucket itself answers (`linkTo`).
 */
export const STORED_FILE_READ_MAX_BYTES = 2048 * 1024 * 1024;

/**
 * A file whose bytes are read as they come and never held whole: a request
 * that is still arriving, or a file on a disk.
 */
export interface IncomingFile {
  /** How many bytes it is, as its sender says. A file that turns out another size is not kept. */
  readonly size: number;
  /** The bytes, in order. Asked for once. */
  bytes(): AsyncIterable<Uint8Array>;
}

/**
 * The files a deployment keeps in its bucket and not in git or the database
 * (D15, D23): which files go there, where each is put, and how one is read
 * back. Optional: a deployment with no bucket has none of this, and keeps
 * what it kept before.
 *
 * Which files: one that is not text. In a space kept in a repository, only
 * from `minBytes` on, since git holds a small one well (D29). In a space kept
 * in the database, every one, since nothing else there can hold it (D52).
 *
 * Where: each file has an object of its own, under the id of its space.
 * When the bucket keeps versions, a new save of the file on the default
 * branch is a new version of the same object, so the bucket holds the file's
 * versions and its own rules decide how long. A bucket that keeps none gets a
 * new object for each save, and the one it replaces is removed
 * (`forget`): no object is ever written over, so what an address names is
 * what it named when it was written, or nothing.
 *
 * A save in a draft always gets a new object. A draft's save into the
 * object of the default branch would make that one the bucket's latest
 * version while the default branch still shows the one before it.
 */
export class FileStorage {
  constructor(
    private readonly store: ObjectStore,
    private readonly minBytes: number = DEFAULT_STORED_FILE_MIN_BYTES,
    /** The most one file may be. */
    readonly maxBytes: number = DEFAULT_STORED_FILE_MAX_BYTES,
  ) {}

  /** Whether a file of `size` bytes that is not text is kept here. */
  takes(size: number, inRepository: boolean): boolean {
    return !inRepository || size >= this.minBytes;
  }

  /**
   * Keep `bytes` as a file of the space. `replaces`: the stored file that is
   * at the path now, if one is. The same bytes as that one are not put again.
   */
  async keep(spaceId: string, bytes: Buffer, replaces: StoredFile | null, onDefaultBranch: boolean): Promise<StoredFile> {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (replaces && replaces.sha256 === sha256 && replaces.size === bytes.byteLength && this.isOf(spaceId, replaces)) return replaces;
    // The same object only where its earlier state stays readable, and only from the branch whose file it is.
    const sameObject = onDefaultBranch && replaces !== null && replaces.version !== null && this.isOf(spaceId, replaces);
    // Every state of one file, on any branch, is under the file's own id: what `purge` removes together.
    const fileId = (replaces && this.isOf(spaceId, replaces) ? fileIdOf(replaces) : null) ?? randomUUID();
    const key = sameObject ? replaces.key : `${spaceId}/${fileId}/${randomUUID()}`;
    const { version } = await this.store.put(key, bytes);
    return { key, version, sha256, size: bytes.byteLength };
  }

  /**
   * Keep `file` as a file of the space, sent to the bucket as its bytes come
   * (D15): what is held of it is one part, whatever its size. `replaces`:
   * the stored file that is at the path now, if one is, so every state of
   * one file stays under one id.
   *
   * Always an object of its own, on the default branch too. The bytes are
   * kept BEFORE the write that names them is let through (its lock, its
   * access rules), so that write holds no lock while a large file arrives;
   * put into the object the path has now, they would be the bucket's latest
   * version of a file whose path may never come to name them. Whoever asked
   * for this names the file (`namingStored`) or gives it up (`discard`).
   */
  async keepFrom(spaceId: string, file: IncomingFile, replaces: StoredFile | null): Promise<StoredFile> {
    if (file.size > this.maxBytes) throw storedFileTooLarge(file.size, this.maxBytes);
    const fileId = (replaces && this.isOf(spaceId, replaces) ? fileIdOf(replaces) : null) ?? randomUUID();
    const key = `${spaceId}/${fileId}/${randomUUID()}`;
    const hash = createHash('sha256');
    let came = 0;
    // Counted and hashed as they pass. A sender's size is its claim: one byte more or fewer, and nothing is kept.
    const counted = async function* (): AsyncGenerator<Uint8Array> {
      for await (const chunk of file.bytes()) {
        came += chunk.byteLength;
        if (came > file.size) throw storedFileIncomplete(came, file.size);
        hash.update(chunk);
        yield chunk;
      }
      if (came !== file.size) throw storedFileIncomplete(came, file.size);
    };
    const { version } = await this.store.putFrom(key, counted(), file.size);
    return { key, version, sha256: hash.digest('hex'), size: came };
  }

  /**
   * Give up a file `keepFrom` kept that no path came to name: its write was
   * refused, or failed. Its object goes from any bucket, one that keeps
   * versions too: no history and no draft ever named it.
   */
  async discard(spaceId: string, file: StoredFile): Promise<void> {
    if (!this.isOf(spaceId, file)) return;
    await this.store.remove(file.key, file.version ?? undefined);
  }

  /**
   * Nothing names the stored file: it was replaced in a space kept in the
   * database and the change is saved, or the write it was put for was
   * refused. In a bucket that keeps no versions its object goes. One with a
   * version stays, as the bucket's rules decide. Never asked of a file a
   * repository has held: git's history and its drafts still name it.
   */
  async forget(spaceId: string, file: StoredFile): Promise<void> {
    if (file.version !== null || !this.isOf(spaceId, file)) return;
    await this.store.remove(file.key);
  }

  /**
   * Remove the stored file for good: every state of it the bucket holds, on
   * any branch and in any version. Its addresses in git's history and in
   * drafts then name nothing, and a read of one says the file is gone.
   */
  async purge(spaceId: string, file: StoredFile): Promise<void> {
    if (!this.canPurge(spaceId, file)) return;
    await this.store.purge(`${spaceId}/${fileIdOf(file)}/`);
  }

  /**
   * Remove every file of a space for good. Asked when the space itself is
   * gone for good: removed from the bin, or its owner's account erased.
   */
  async purgeSpace(spaceId: string): Promise<void> {
    await this.store.purge(`${spaceId}/`);
  }

  /** Whether `purge` removes this file: one of this space, kept under a file id of its own (`<space>/<file>/<state>`). */
  canPurge(spaceId: string, file: StoredFile): boolean {
    return this.isOf(spaceId, file) && fileIdOf(file) !== null;
  }

  /** Whether the address is one of this space: an address is followed only where it stands in the space it was saved in. */
  isOf(spaceId: string, file: StoredFile): boolean {
    return file.key.startsWith(`${spaceId}/`);
  }

  /**
   * The file's bytes; `first`: at most that many from its start. A file
   * larger than is read into memory is refused whole, and says how it is had.
   */
  async bytesOf(file: StoredFile, first?: number): Promise<Buffer> {
    if (first === undefined && file.size > STORED_FILE_READ_MAX_BYTES) throw storedFileTooLargeToRead(file.size);
    const bytes = await this.store.get(file.key, file.version, first);
    if (bytes === null) throw storedFileGone();
    return bytes;
  }

  /**
   * An address the bucket itself answers the file at for `seconds`, so its
   * bytes never pass through this server; null when the bucket gives none.
   * `as` says what it is answered as, from the file's first bytes. A file
   * that is gone is said so here, and no link to nothing is given.
   */
  async linkTo(file: StoredFile, as: (head: Buffer) => ObjectLinkAnswer, seconds: number): Promise<string | null> {
    if (!this.store.link) return null;
    return this.store.link(file.key, file.version, { ...as(await this.bytesOf(file, LINK_HEAD_BYTES)), seconds });
  }

  /** What every address `linkTo` gives starts with; null when the bucket gives none. */
  async linkBase(): Promise<string | null> {
    return (await this.store.linkBase?.()) ?? null;
  }
}

/** How much of a file is read to say what its link is answered as. */
const LINK_HEAD_BYTES = 512;

/** The id every state of the file is kept under (`<space>/<file>/<state>`), or null for a key of another shape. */
const fileIdOf = (file: StoredFile): string | null => {
  const parts = file.key.split('/');
  return parts.length === 3 ? parts[1]! : null;
};

/** Why a file cannot be deleted permanently: only one the object storage holds, on the default branch, can. */
export const notInObjectStorage = (path: string): string =>
  `"${path}" cannot be deleted permanently: only a file kept in the object storage can, and only on the default branch. ` +
  'Nothing was deleted. Delete it without `permanently`; its earlier states stay in the history.';

export const storedFileGone = (): StoredFileError =>
  new StoredFileError('This file is no longer available: it is no longer kept in the object storage.', 410, 'stored-file-gone');

const megabytesOf = (bytes: number): string => Math.ceil(bytes / (1024 * 1024)).toLocaleString('en-US');

/** A file larger than is read into memory was asked for whole. */
export const storedFileTooLargeToRead = (size: number): StoredFileError =>
  new StoredFileError(
    `This file is ${megabytesOf(size)} MB, more than the ${megabytesOf(STORED_FILE_READ_MAX_BYTES)} MB that are read through Hexis at once. ` +
      'It is downloaded from the object storage itself: `request_file_download` gives a link to it.',
    413,
    'stored-file-too-large-to-read',
  );

const storedFileTooLarge = (size: number, most: number): StoredFileError =>
  new StoredFileError(
    `The file is ${megabytesOf(size)} MB, larger than ${Number((most / (1024 * 1024)).toFixed(2))} MB, the most one file may be. Nothing was saved.`,
    413,
    'stored-file-too-large',
  );

const storedFileIncomplete = (came: number, announced: number): StoredFileError =>
  new StoredFileError(
    `The file was announced as ${announced} bytes and ${came > announced ? 'more' : `only ${came}`} arrived. Nothing was saved. Send it again.`,
    400,
    'stored-file-incomplete',
  );

/**
 * The addresses being named by the write that is running: of files this
 * server kept a moment ago (`FileStorage.keepFrom`), for that write.
 */
const naming = new AsyncLocalStorage<ReadonlySet<string>>();

/**
 * Run `write` as the write that names `file`, which this server kept for it
 * a moment ago. Inside it, and nowhere else, a write whose content is the
 * file's address is taken as given, so a file that arrived as a stream goes
 * through the same write as any other: its lock, its access rules, its
 * commit. Everywhere else an address a caller sends is refused
 * (`stored-file-address`), since one written by hand could name a file its
 * writer may not read.
 */
export function namingStored<T>(file: StoredFile, write: () => Promise<T>): Promise<T> {
  return naming.run(new Set([...(naming.getStore() ?? []), storedFileAddress(file)]), write);
}

/** The stored file `content` is the address of, when the write that is running names it (`namingStored`); else null. */
export function namedNow(content: string | Uint8Array | null | undefined): StoredFile | null {
  const names = naming.getStore();
  if (!names) return null;
  const file = storedFileOf(content);
  return file !== null && names.has(storedFileAddress(file)) ? file : null;
}

/**
 * How a file that is still arriving is kept, for a writer of a branch: asked
 * with the path it will stand at.
 */
export interface StoredFileKeeps {
  /**
   * Keep `file` for the path (from the repository's root) as a file of the
   * space that path is in. Null when the file storage does not take it
   * there: the deployment has none, the path is in no space, or the storage
   * leaves a file of that size to git.
   */
  keepFrom(workspaceId: string, repositoryPath: string, file: IncomingFile, replaces: StoredFile | null): Promise<StoredFile | null>;
  /** Whether `keepFrom` would keep a file of `size` bytes for the path, and not answer null. */
  takes(workspaceId: string, repositoryPath: string, size: number): boolean;
  /** `FileStorage.discard`, of a file `keepFrom` answered for the path. */
  discard(workspaceId: string, repositoryPath: string, file: StoredFile): Promise<void>;
}

export const fileStorageNotSetUp = (): StoredFileError =>
  new StoredFileError(
    'This file is not available: it is kept in an object storage, and this deployment has none set up any more. An admin sets one under Deployment, Object storage.',
    503,
    'file-storage-not-set-up',
  );

/**
 * What a reader of a branch does with bytes it read from git or a disk: a
 * stored file's address is followed, anything else is what it is.
 */
export interface StoredFileReads {
  /**
   * The file `bytes` are the address of, when the path is in a space that
   * address is of; else `bytes`. `first`: at most that many bytes of the file.
   */
  resolved(workspaceId: string, repositoryPath: string, bytes: Buffer, first?: number): Promise<Buffer>;
  /** The stored file `bytes` are the address of, when the path is in a space that address is of; else null. */
  fileAt(workspaceId: string, repositoryPath: string, bytes: Buffer): StoredFile | null;
  /** `FileStorage.linkTo`, of the deployment's file storage as it is set now. */
  linkTo(file: StoredFile, as: (head: Buffer) => ObjectLinkAnswer, seconds: number): Promise<string | null>;
  /** `FileStorage.linkBase`, of the deployment's file storage as it is set now; null with none. */
  linkBase(): Promise<string | null>;
}

/** The stored file an address stands for, when `bytes` are one a reader in `spaceId` follows. */
export function followed(storage: FileStorage | null, spaceId: string | null, bytes: Uint8Array): StoredFile | null {
  const file = storedFileOf(bytes);
  if (file === null || spaceId === null) return null;
  // An address copied here from another space is text like any other.
  if (!file.key.startsWith(`${spaceId}/`)) return null;
  if (storage === null) throw fileStorageNotSetUp();
  return file;
}
