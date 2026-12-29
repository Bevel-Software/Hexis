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
   * Put the bytes `body` gives, in order, at `key`, over what is there:
   * `size` of them, sent on as they come and never held whole. Answers as
   * `put` does. When `body` fails, so does this, and nothing was put: what
   * was at `key` is still there.
   */
  putFrom(key: string, body: AsyncIterable<Uint8Array>, size: number): Promise<{ version: string | null }>;
  /**
   * The bytes at `key`: of that `version`, or of what is there now when
   * `version` is null. `first`: at most that many bytes from the start.
   * Null when the bucket holds no such object or version.
   */
  get(key: string, version: string | null, first?: number): Promise<Buffer | null>;
  /**
   * Remove what is at `key` now. Nothing when nothing is there. A bucket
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
}

/** What a linked object is answered as. */
export interface ObjectLinkAnswer {
  /** The `Content-Type` of the answer. */
  contentType: string;
  /** The `Content-Disposition` of the answer. */
  disposition: string;
}
