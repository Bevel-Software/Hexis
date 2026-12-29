import { createHash, randomUUID } from 'node:crypto';
import type { ObjectLinkAnswer, ObjectStore } from './object-store.contract.js';
import { StoredFileError, storedFileOf, type StoredFile } from './stored-file.js';

/** A file that is not text goes to the file storage from this size on, in a space kept in a repository. */
export const DEFAULT_STORED_FILE_MIN_BYTES = 1024 * 1024;
/** The most one file may be, in a deployment with a file storage that names no other limit. */
export const DEFAULT_STORED_FILE_MAX_BYTES = 100 * 1024 * 1024;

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

  /** The file's bytes; `first`: at most that many from its start. */
  async bytesOf(file: StoredFile, first?: number): Promise<Buffer> {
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
