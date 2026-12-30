import { randomUUID } from 'node:crypto';
import { isTextPath } from './file-kind.js';
import type { ObjectLinkAnswer, ObjectStore } from './object-store.contract.js';
import { StoredFileError, storedFileOf, type StoredFile } from './stored-file.js';

/** A text file goes to the file storage from this size on (`S3_MIN_FILE_MB`); a smaller one stays in the space. */
export const DEFAULT_STORED_FILE_MIN_BYTES = 10 * 1024 * 1024;
/** The most one file may be, in a deployment with a file storage that names no other limit. */
export const DEFAULT_STORED_FILE_MAX_BYTES = 100 * 1024 * 1024;
/**
 * The most of one stored file that is read into Hexis itself (`read_file`, a
 * folder's zip, a copy to a space): most readers hold a file whole. A larger
 * one is had through a link the bucket answers (`linkTo`).
 */
export const STORED_FILE_READ_MAX_BYTES = 2048 * 1024 * 1024;
/** One part of an upload, as the client sends it: 16 MB, the last part smaller. 20 GB stays below S3's 10,000 parts. */
export const UPLOAD_PART_BYTES = 16 * 1024 * 1024;

/** How many parts an upload of `size` bytes is sent in. */
export function partCountOf(size: number): number {
  return Math.max(1, Math.ceil(size / UPLOAD_PART_BYTES));
}

/** How many bytes part `part` (from 1) of an upload of `size` bytes is. */
export function partBytesOf(size: number, part: number): number {
  return part < partCountOf(size) ? UPLOAD_PART_BYTES : size - (partCountOf(size) - 1) * UPLOAD_PART_BYTES;
}

/** Where a file is kept: in the bucket, or in the space (its repository, or the database of a space that has none). */
export type FilePlace = 'bucket' | 'space';

/**
 * Where a file at `path` of `size` bytes is kept. With a file storage, a
 * text file below `S3_MIN_FILE_MB` stays in the space and every other file
 * goes to the bucket. Without one, everything stays in the space, as it
 * always did. Text or not is said by the path's extension (`isTextPath`),
 * never by the bytes, so an upload is told its place before a byte is sent and
 * a file lands in the same place alone, out of a `.zip` or copied. An empty
 * file stays in the space whatever its name: there is nothing to keep
 * elsewhere, and a bucket upload has no part to send. Asked of
 * every file saved as bytes; text a caller saves as text, to edit it again
 * (`SpaceFiles.write`), stays in the space whatever its name.
 *
 * `mostText`: the most text the space itself can hold, for one that holds
 * less than `S3_MIN_FILE_MB` (a space kept in the database).
 */
export function placeFor(storage: FileStorage | null, path: string, size: number, mostText = Infinity): FilePlace {
  return storage !== null && size > 0 && (!isTextPath(path) || size >= storage.minBytes || size > mostText) ? 'bucket' : 'space';
}

/**
 * The files a deployment keeps in its bucket and not in git or the database
 * (D15, D23): which files go there, where each is put, and how one is read
 * back. Optional: a deployment with no bucket has none of this, and keeps
 * what it kept before.
 *
 * Which files: every file that is not text, however small, and a text file
 * from `minBytes` on (`placeFor`). A smaller text file stays in the space,
 * where it is searched.
 *
 * Where: under the id of its space, then an id of the file. An upload is
 * always a new object. When the bucket keeps versions, a save whose bytes
 * Hexis itself puts (`keep`) over a stored file on the default branch is a new
 * version of that file's object, and the bucket's own rules decide how long
 * versions stay. A bucket that keeps none gets a new object for each save,
 * the same bytes included, and the one it replaces is removed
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
    /** A text file from this size on is kept here (`placeFor`). */
    readonly minBytes: number = DEFAULT_STORED_FILE_MIN_BYTES,
    /** The most one file may be. */
    readonly maxBytes: number = DEFAULT_STORED_FILE_MAX_BYTES,
  ) {}

  /**
   * Keep `bytes` as a file of the space. `replaces`: the stored file that is
   * at the path now, if one is.
   */
  async keep(spaceId: string, bytes: Buffer, replaces: StoredFile | null, onDefaultBranch: boolean): Promise<StoredFile> {
    // The same object only where its earlier state stays readable, and only from the branch whose file it is.
    const sameObject = onDefaultBranch && replaces !== null && replaces.version !== null && this.isOf(spaceId, replaces);
    const key = sameObject ? replaces.key : this.newKey(spaceId, replaces);
    const { version } = await this.store.put(key, bytes);
    return { key, version, sha256: null, size: bytes.byteLength };
  }

  /** A key no object has: under the id of the file `replaces` is a state of, so `purge` removes them together. */
  private newKey(spaceId: string, replaces: StoredFile | null): string {
    const fileId = (replaces && this.isOf(spaceId, replaces) ? fileIdOf(replaces) : null) ?? randomUUID();
    return `${spaceId}/${fileId}/${randomUUID()}`;
  }

  // ── An upload the client sends to the bucket in parts ───────────────────
  //
  // Always an object of its own, on the default branch too: the object is
  // made before the write that names it is let through, and put into the
  // object the path has now it would be the bucket's latest version of a
  // file the path may never come to name.

  /** Open an upload for a file of the space. Answers the key it will be at, and the upload's id. */
  async startUpload(spaceId: string, replaces: StoredFile | null): Promise<{ key: string; uploadId: string }> {
    const key = this.newKey(spaceId, replaces);
    return { key, uploadId: await this.store.startUpload(key) };
  }

  /** The address part `part` of an upload of `size` bytes is sent to, for `seconds`: bound to its number and length. */
  partLink(key: string, uploadId: string, size: number, part: number, seconds: number): Promise<string> {
    return this.store.partLink(key, uploadId, part, partBytesOf(size, part), seconds);
  }

  /**
   * Finish an upload of `size` bytes from the parts the bucket holds, and
   * answer the stored file. Refused (`stored-file-incomplete`) when a part
   * is missing or of another length than its place says. On that refusal
   * and on any other failure the upload is dropped; a drop the bucket
   * refuses is left to its rule that removes unfinished uploads after a day.
   */
  async finishUpload(key: string, uploadId: string, size: number): Promise<StoredFile> {
    // One way out for every failure before the object exists: the upload is dropped, and a drop
    // that fails is left to the bucket's own rule, so the caller still gets the failure itself.
    try {
      const parts = await this.store.listParts(key, uploadId);
      const count = partCountOf(size);
      const fits = parts.length === count && parts.every((one, i) => one.part === i + 1 && one.bytes === partBytesOf(size, one.part));
      if (!fits) throw storedFileIncomplete(size, count, parts.length, parts.reduce((sum, one) => sum + one.bytes, 0));
      const { version } = await this.store.completeUpload(key, uploadId, parts);
      return { key, version, sha256: null, size };
    } catch (err) {
      await this.store.abortUpload(key, uploadId).catch(() => undefined);
      throw err;
    }
  }

  /** Drop an upload that was not finished, with every part of it. */
  abortUpload(key: string, uploadId: string): Promise<void> {
    return this.store.abortUpload(key, uploadId);
  }

  /**
   * Remove a file an upload finished that no path came to name: its write
   * was refused, or failed. Its object goes from any bucket, one that keeps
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
   * larger than is read into Hexis at once is refused whole, and the refusal
   * says how it is had.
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

/** A file larger than is read into Hexis was asked for whole. */
const storedFileTooLargeToRead = (size: number): StoredFileError =>
  new StoredFileError(
    `This file is ${megabytesOf(size)} MB, more than the ${megabytesOf(STORED_FILE_READ_MAX_BYTES)} MB that are read through Hexis at once. ` +
      'Download it from the object storage itself: `request_file_download` gives a link to it.',
    413,
    'stored-file-too-large-to-read',
  );

const storedFileIncomplete = (size: number, count: number, arrived: number, bytes: number): StoredFileError =>
  new StoredFileError(
    `The upload is incomplete: the file was announced as ${size} bytes in ${count} part(s), and the storage holds ${arrived} part(s) of ${bytes} bytes in all, ` +
      'each part the length its address was signed for. Nothing was saved, and what arrived was removed. Ask `request_file_upload` again and send every part.',
    400,
    'stored-file-incomplete',
  );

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
