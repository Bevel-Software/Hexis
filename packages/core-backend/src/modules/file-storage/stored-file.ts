import { VersionControlDomainError } from '../../shared/domain-errors.js';

/**
 * A file whose bytes are kept in the file storage (an S3 bucket) and not in
 * git or the database (D15, D23).
 *
 * What stands in its place is one line, an address:
 *
 *     hexis-file://<key>?size=<bytes>[&version=<id>]
 *
 * In a space kept in a repository that line is what git holds at the file's
 * path, so a clone made outside Hexis shows the address and never the bytes.
 * The file's node keeps the same address (`storage_url`). Whoever reads the
 * file through Hexis is given the file.
 *
 * The address names no bucket and holds no secret: the bucket is the
 * deployment's, and what a reader may read is decided by the access rules of
 * the path the address stands at, never by knowing it. `key` begins with the
 * id of the space the file was saved in, and an address is followed only
 * where it stands in that space. `version` is the bucket's own version of
 * the object, there when the bucket keeps versions. `size` is of the file's
 * bytes. Hexis computes no hash of a file it keeps: one sent to the bucket in
 * parts never passes through it. An address written before that carries
 * `sha256=<hex>` too, and still reads.
 */
export interface StoredFile {
  readonly key: string;
  readonly version: string | null;
  /** Of the bytes, in an address written before Hexis stopped hashing them; else null. */
  readonly sha256: string | null;
  readonly size: number;
}

const SCHEME = 'hexis-file://';

/** No address is longer than this; a longer file is never one. */
export const STORED_FILE_ADDRESS_MAX_BYTES = 2048;
/** No address is shorter than this (the scheme, a key of two parts and a size). */
export const STORED_FILE_ADDRESS_MIN_BYTES = 23;

const ADDRESS = /^hexis-file:\/\/([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+)\?(?:sha256=([0-9a-f]{64})&)?size=(\d{1,15})(?:&version=([A-Za-z0-9._~!'()*%-]{1,1024}))?\n?$/;

/** The address of a stored file, as a node keeps it. */
export function storedFileAddress(file: StoredFile): string {
  const version = file.version === null ? '' : `&version=${encodeURIComponent(file.version)}`;
  const sha256 = file.sha256 === null ? '' : `sha256=${file.sha256}&`;
  return `${SCHEME}${file.key}?${sha256}size=${file.size}${version}`;
}

/** What git holds at the path of a stored file: its address, as one line. */
export function storedFileText(file: StoredFile): string {
  return `${storedFileAddress(file)}\n`;
}

/**
 * The content of the one write that may name a stored file by its address:
 * the write `apply_file_upload` makes for a file it finished in the bucket.
 * The file is carried by the value the write is given, as an argument of
 * that write, and by nothing that runs around it. Any other content that is
 * an address is one a caller wrote, and is refused (`stored-file-address`),
 * since it could name a file its writer may not read. A copy of the bytes
 * carries no file: a caller that has only text cannot make one.
 */
// eslint-disable-next-line bevel/no-worker-local-state -- keyed by the value one write is given, and read by that write alone; no other request holds the value
const NAMING = new WeakMap<Uint8Array, StoredFile>();

/** The content a write is given to name `file` at its path: the file's address, as its one line. */
export function namingContent(file: StoredFile): Buffer {
  const line = Buffer.from(storedFileText(file), 'utf-8');
  NAMING.set(line, file);
  return line;
}

/** The stored file `content` names, when it is content `namingContent` made; else null. */
export function namedBy(content: unknown): StoredFile | null {
  return content instanceof Uint8Array ? (NAMING.get(content) ?? null) : null;
}

/** The stored file `content` is the address of, or null when it is anything else. */
export function storedFileOf(content: string | Uint8Array | null | undefined): StoredFile | null {
  if (content === null || content === undefined) return null;
  if (typeof content !== 'string') {
    if (content.byteLength > STORED_FILE_ADDRESS_MAX_BYTES) return null;
    content = Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString('utf-8');
  }
  if (content.length > STORED_FILE_ADDRESS_MAX_BYTES || !content.startsWith(SCHEME)) return null;
  const found = ADDRESS.exec(content);
  if (!found) return null;
  // A key never walks: a service that resolved `..` would be led out of the space the key starts with.
  if (found[1]!.split('/').some((part) => part === '.' || part === '..')) return null;
  let version: string | null = null;
  if (found[4] !== undefined) {
    try {
      version = decodeURIComponent(found[4]);
    } catch {
      return null;
    }
  }
  return { key: found[1]!, version, sha256: found[2] ?? null, size: Number(found[3]) };
}

/** Whether a file that starts with `head` may be a stored file's address: decided from its first bytes, before the rest is read. */
export function startsLikeStoredFile(head: Uint8Array): boolean {
  const start = Buffer.from(head.buffer, head.byteOffset, Math.min(head.byteLength, SCHEME.length)).toString('latin1');
  return start.length > 0 && SCHEME.startsWith(start);
}

/** A stored file could not be kept or read. `payload.kind` says why. */
export class StoredFileError extends VersionControlDomainError {
  constructor(
    message: string,
    status: number,
    kind:
      | 'file-storage-not-set-up'
      | 'stored-file-gone'
      | 'stored-file-address'
      | 'stored-file-too-large'
      | 'stored-file-too-large-to-read'
      | 'stored-file-incomplete'
      | 'stored-file-not-its-kind',
  ) {
    super(message, status, { kind });
    this.name = 'StoredFileError';
  }
}
