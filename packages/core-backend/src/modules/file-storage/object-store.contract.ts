/**
 * The bucket the file storage keeps its objects in, as the file storage uses
 * it. One implementation speaks S3 (`S3ObjectStore`).
 */
export interface ObjectStore {
  /**
   * Put `bytes` at `key`, over what is there. Answers the version the bucket
   * gave the object, or null when the bucket keeps no versions.
   */
  put(key: string, bytes: Buffer): Promise<{ version: string | null }>;
  /**
   * The bytes at `key`: of that `version`, or of what is there now when
   * `version` is null. `first`: at most that many bytes from the start.
   * Null when the bucket holds no such object or version.
   */
  get(key: string, version: string | null, first?: number): Promise<Buffer | null>;
  /**
   * Remove what is at `key` now. Nothing when nothing is there, or when `version` is already gone. A bucket
   * that keeps versions keeps the earlier ones: they still answer by their id.
   * With `version`, that version itself is removed for good, and no other.
   */
  remove(key: string, version?: string): Promise<void>;
  /**
   * Remove for good every object in the folder `prefix`, which ends with
   * `/`, with every version of each: nothing of them answers afterwards, by
   * any id. A prefix that names no folder is refused, so a key never takes
   * the objects whose keys only start as it does.
   */
  purge(prefix: string): Promise<void>;
  /**
   * An address the bucket itself answers the object at, to whoever holds it,
   * until `seconds` have passed: the bytes then never pass through this
   * server. Absent on a store that has no address a browser can reach.
   */
  link?(key: string, version: string | null, as: ObjectLinkAnswer & { seconds: number }): Promise<string>;
  /**
   * What every address `link` gives starts with, up to and with the folder
   * this deployment keeps its objects in: it ends with `/`.
   */
  linkBase?(): Promise<string>;

  // ── An upload in parts the client sends to the bucket itself (S3 multipart) ──

  /** Open an upload in parts for `key`. Answers its id. Nothing of the upload is readable at `key` until it is finished: what is there before stays. */
  startUpload(key: string): Promise<string>;
  /**
   * An address the bucket takes part `part` of the upload at, by `PUT`, for
   * `seconds`: bound to that part's number and to `bytes`, its exact length.
   */
  partLink(key: string, uploadId: string, part: number, bytes: number, seconds: number): Promise<string>;
  /** The parts the bucket holds of the upload, by number, with their size and `ETag`. */
  listParts(key: string, uploadId: string): Promise<UploadedPart[]>;
  /** Join `parts` into the object at `key`. Answers the version, as `put` does. */
  completeUpload(key: string, uploadId: string, parts: readonly UploadedPart[]): Promise<{ version: string | null }>;
  /** Drop the upload and every part of it. Nothing when it is gone already. */
  abortUpload(key: string, uploadId: string): Promise<void>;
  /**
   * Set the bucket's rules an upload from a browser needs: `PUT`, `GET` and
   * `HEAD` from `origin` with `ETag` readable (CORS), and the removal of an
   * unfinished upload after one day, where the service offers such a rule.
   */
  setUploadRules(origin: string): Promise<void>;
}

/** One part of an upload in parts, as the bucket holds it. */
export interface UploadedPart {
  readonly part: number;
  readonly bytes: number;
  readonly etag: string;
}

/** What a linked object is answered as. */
export interface ObjectLinkAnswer {
  /** The `Content-Type` of the answer. */
  contentType: string;
  /** The `Content-Disposition` of the answer. */
  disposition: string;
}
