import { randomUUID } from 'node:crypto';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { ObjectLinkAnswer, ObjectStore } from './object-store.contract.js';

/** Where a deployment's bucket is, and how it is signed in to. */
export interface S3Config {
  readonly bucket: string;
  /** The address of the service, for one that is not AWS (MinIO, Cloudflare R2, Hetzner, Backblaze). Absent: AWS. */
  readonly endpoint?: string;
  readonly region: string;
  /** Absent: the credentials the AWS SDK finds by itself (the environment, an instance role). */
  readonly accessKeyId?: string;
  readonly secretAccessKey?: string;
  /** The bucket in the path and not in the host name, as most services that are not AWS want it. */
  readonly forcePathStyle: boolean;
  /** Put before every key, so one bucket can serve several deployments. `''` for none. */
  readonly prefix: string;
}

/**
 * The file storage's settings from the environment, or null when no bucket
 * is named: the file storage is optional, and `S3_BUCKET` is what turns it on.
 * `folder` is the folder of the bucket this deployment keeps its files under:
 * its tenant id, so deployments with different tenant ids never share a folder.
 * It is no setting: a changed folder would hide every file saved before.
 */
export function s3ConfigFromEnv(env: Record<string, string | undefined>, folder: string): S3Config | null {
  const bucket = env.S3_BUCKET?.trim();
  if (!bucket) return null;
  const endpoint = env.S3_ENDPOINT?.trim() || undefined;
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim() || undefined;
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim() || undefined;
  if ((accessKeyId === undefined) !== (secretAccessKey === undefined)) {
    throw new Error('S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are set together, or neither is.');
  }
  const style = env.S3_FORCE_PATH_STYLE?.trim().toLowerCase();
  const prefix = folder.trim().replace(/^\/+|\/+$/g, '');
  return {
    bucket,
    endpoint,
    region: env.S3_REGION?.trim() || 'us-east-1',
    accessKeyId,
    secretAccessKey,
    // A service with an address of its own is almost always one that wants the path style.
    forcePathStyle: style === undefined || style === '' ? endpoint !== undefined : style === 'true' || style === '1',
    prefix: prefix === '' ? '' : `${prefix}/`,
  };
}

/**
 * The most megabytes `S3_MIN_FILE_MB` may name. A file below that setting is
 * kept in git, and is held in memory while it is saved and read.
 */
export const STORED_FILE_SIZE_SETTING_MAX_MB = 2048;

/**
 * The most megabytes `S3_MAX_FILE_MB` may name: 20 GB. A file larger than the
 * deployment holds in memory is sent to the bucket in parts as it arrives
 * (`putFrom`), so this is no limit of memory. It bounds what one upload may
 * take of the disk an agent's upload waits on before it is applied.
 */
export const STORED_FILE_MAX_SETTING_MAX_MB = 20_480;

/** What is wrong with a size typed in megabytes (`0.5`, `100`), or null. `most`: the most it may be. */
export function megabytesProblem(raw: string, most: number = STORED_FILE_SIZE_SETTING_MAX_MB): string | null {
  if (!/^\d+(\.\d+)?$/.test(raw.trim())) return 'Enter a size in megabytes, such as 100 or 0.5.';
  return Number(raw) > most ? `At most ${most} MB.` : null;
}

const megabytes = (env: Record<string, string | undefined>, name: string, most?: number): number | undefined => {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  const problem = megabytesProblem(raw, most);
  if (problem) throw new Error(`${name} is "${raw}". ${problem}`);
  return Math.floor(Number(raw) * 1024 * 1024);
};

/**
 * The sizes the file storage goes by, in bytes; undefined for a default.
 * `minBytes`: from what size on a file that is not text goes to the bucket
 * in a space kept in a repository (`S3_MIN_FILE_MB`). `maxBytes`: the most
 * one file may be (`S3_MAX_FILE_MB`).
 */
export function storedFileSizesFromEnv(env: Record<string, string | undefined>): { minBytes?: number; maxBytes?: number } {
  const maxBytes = megabytes(env, 'S3_MAX_FILE_MB', STORED_FILE_MAX_SETTING_MAX_MB);
  if (maxBytes !== undefined && maxBytes < 1) throw new Error(`S3_MAX_FILE_MB is "${env.S3_MAX_FILE_MB}". Enter a size above zero.`);
  return { minBytes: megabytes(env, 'S3_MIN_FILE_MB'), maxBytes };
}

const isAbsent = (err: unknown): boolean => {
  const { name, $metadata } = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  // A bucket that is not there is a wrong setting, never a file that is gone.
  if (name === 'NoSuchBucket') return false;
  return name === 'NoSuchKey' || name === 'NoSuchVersion' || name === 'NotFound' || $metadata?.httpStatusCode === 404;
};

/** A service that does not list versions says so in one of these ways. */
const isNotOffered = (err: unknown): boolean => {
  const { name, $metadata } = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return name === 'NotImplemented' || name === 'MethodNotAllowed' || $metadata?.httpStatusCode === 501 || $metadata?.httpStatusCode === 405;
};

/**
 * One part of a file put in parts: 16 MB. What `putFrom` holds in memory of
 * a file, whatever the file's size. Every service that speaks S3 takes a
 * part of 5 MB or more.
 */
export const PART_BYTES = 16 * 1024 * 1024;

/** The most parts one object may be put in, on every service that speaks S3. */
const MOST_PARTS = 10_000;

/** `body` as buffers of `partBytes` each, the last one of what is left; none for a body of no bytes. */
async function* partsOf(body: AsyncIterable<Uint8Array>, partBytes: number): AsyncGenerator<Buffer> {
  let held: Buffer[] = [];
  let holding = 0;
  for await (const chunk of body) {
    let rest = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    while (holding + rest.byteLength >= partBytes) {
      const take = partBytes - holding;
      held.push(rest.subarray(0, take));
      // A copy: the chunks are the sender's, and may be written over once the next is asked for.
      yield Buffer.concat(held, partBytes);
      held = [];
      holding = 0;
      rest = rest.subarray(take);
    }
    if (rest.byteLength > 0) {
      held.push(rest);
      holding += rest.byteLength;
    }
  }
  if (holding > 0) yield Buffer.concat(held, holding);
}

/** The version a put answered, or null: a bucket whose versions were switched off again answers the word `null`. */
const versionOf = (version: string | undefined): string | null => (version === undefined || version === '' || version === 'null' ? null : version);

/**
 * A bucket of any service that speaks S3. A save and a read use only what
 * every such service answers: put, get and delete of one object, and a put
 * in parts for a file that is sent as it arrives. Whether the bucket keeps
 * versions is read from what a put answers, so nothing is asked that a
 * service may not have. Only a permanent removal (`purge`) lists.
 */
export class S3ObjectStore implements ObjectStore {
  private readonly client: S3Client;

  /** `client`: the one to speak to the service through, for a test that stands in for the service. */
  constructor(
    private readonly config: S3Config,
    client?: S3Client,
  ) {
    this.client = client ?? new S3Client({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      forcePathStyle: config.forcePathStyle,
      ...(config.accessKeyId && config.secretAccessKey
        ? { credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey } }
        : {}),
      // The newer checksums are AWS's own: several services that speak S3 refuse a request that carries them.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  private at(key: string): { Bucket: string; Key: string } {
    return { Bucket: this.config.bucket, Key: `${this.config.prefix}${key}` };
  }

  async put(key: string, bytes: Buffer): Promise<{ version: string | null }> {
    const put = await this.client.send(new PutObjectCommand({ ...this.at(key), Body: bytes, ContentLength: bytes.byteLength }));
    return { version: versionOf(put.VersionId) };
  }

  /**
   * In parts, each sent once it is full, so one part is held and never the
   * file. A body of one part or less is one plain put. The object is there
   * only once every part arrived and the service joined them: until then
   * nothing reads it, and a failure asks the service to drop the parts.
   */
  async putFrom(key: string, body: AsyncIterable<Uint8Array>, size: number): Promise<{ version: string | null }> {
    // Larger parts for a file that would need more than the service takes.
    const parts = partsOf(body, Math.max(PART_BYTES, Math.ceil(size / MOST_PARTS)));
    const first = await parts.next();
    if (first.done) return this.put(key, Buffer.alloc(0));
    let next = await parts.next();
    if (next.done) return this.put(key, first.value);
    const at = this.at(key);
    const { UploadId } = await this.client.send(new CreateMultipartUploadCommand(at));
    if (!UploadId) throw new Error(`The bucket did not open a put in parts for the object at ${key}.`);
    try {
      const sent: Array<{ ETag: string; PartNumber: number }> = [];
      const send = async (part: Buffer): Promise<void> => {
        const PartNumber = sent.length + 1;
        const { ETag } = await this.client.send(new UploadPartCommand({ ...at, UploadId, PartNumber, Body: part, ContentLength: part.byteLength }));
        if (!ETag) throw new Error(`The bucket did not name part ${PartNumber} of the object at ${key}.`);
        sent.push({ ETag, PartNumber });
      };
      await send(first.value);
      while (!next.done) {
        await send(next.value);
        next = await parts.next();
      }
      const joined = await this.client.send(new CompleteMultipartUploadCommand({ ...at, UploadId, MultipartUpload: { Parts: sent } }));
      return { version: versionOf(joined.VersionId) };
    } catch (err) {
      // The parts sent so far are no object, and are kept (and paid for) until the service is told to drop them.
      await this.client.send(new AbortMultipartUploadCommand({ ...at, UploadId })).catch(() => undefined);
      throw err;
    }
  }

  async get(key: string, version: string | null, first?: number): Promise<Buffer | null> {
    // None of its bytes are wanted: one is asked for, so an object that is not there still answers null.
    const none = first !== undefined && first <= 0;
    try {
      const got = await this.client.send(
        new GetObjectCommand({
          ...this.at(key),
          ...(version === null ? {} : { VersionId: version }),
          ...(first === undefined ? {} : { Range: `bytes=0-${none ? 0 : first - 1}` }),
        }),
      );
      if (!got.Body) throw new Error(`The bucket answered the object at ${key} with no body.`);
      const bytes = Buffer.from(await got.Body.transformToByteArray());
      return none ? Buffer.alloc(0) : bytes;
    } catch (err) {
      if (isAbsent(err)) return null;
      // A range past the end of an empty object.
      if ((err as { name?: string }).name === 'InvalidRange') return Buffer.alloc(0);
      throw err;
    }
  }

  /** Signed by this server alone: the bucket is not asked, so a link to an object that is gone is still given. */
  link(key: string, version: string | null, as: ObjectLinkAnswer & { seconds: number }): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        ...this.at(key),
        ...(version === null ? {} : { VersionId: version }),
        ResponseContentType: as.contentType,
        ResponseContentDisposition: as.disposition,
      }),
      { expiresIn: as.seconds },
    );
  }

  private base: Promise<string> | null = null;

  linkBase(): Promise<string> {
    // Read off a link to a key of one letter: where the bucket's name goes (the host or the path) is the SDK's to say.
    this.base ??= getSignedUrl(this.client, new GetObjectCommand(this.at('x')), { expiresIn: 60 }).then((link) => {
      const url = new URL(link);
      return `${url.origin}${url.pathname.slice(0, -1)}`;
    });
    return this.base;
  }

  async remove(key: string, version?: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ ...this.at(key), ...(version === undefined ? {} : { VersionId: version }) }));
  }

  async purge(prefix: string): Promise<void> {
    if (!prefix.endsWith('/')) throw new Error(`a prefix to remove names a folder and ends with "/": ${prefix}`);
    const Bucket = this.config.bucket;
    const Prefix = `${this.config.prefix}${prefix}`;
    // Every version first, where the service lists them: a plain delete in a bucket that keeps
    // versions only hides the object. Each is deleted by the id it is listed with, `null` too:
    // that is the state saved before the bucket kept versions, and naming it removes it itself.
    let KeyMarker: string | undefined;
    let VersionIdMarker: string | undefined;
    let listsVersions = true;
    do {
      // Only the listing decides whether the service offers versions: a delete it refuses is a failure.
      const page = await this.client.send(new ListObjectVersionsCommand({ Bucket, Prefix, KeyMarker, VersionIdMarker })).catch((err: unknown) => {
        if (KeyMarker === undefined && isNotOffered(err)) return null;
        throw err;
      });
      if (page === null) {
        listsVersions = false;
        break;
      }
      for (const one of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) {
        if (one.Key === undefined) continue;
        await this.client.send(new DeleteObjectCommand({ Bucket, Key: one.Key, ...(one.VersionId ? { VersionId: one.VersionId } : {}) }));
      }
      KeyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
      VersionIdMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
    } while (KeyMarker !== undefined);
    if (listsVersions) return;
    // A service with no versions to list: the objects themselves.
    let ContinuationToken: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken }));
      for (const one of page.Contents ?? []) {
        if (one.Key !== undefined) await this.client.send(new DeleteObjectCommand({ Bucket, Key: one.Key }));
      }
      ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (ContinuationToken !== undefined);
  }

  /**
   * Whether the bucket can be used as it is set: an object is put, read back
   * and removed. Null when it can, else what the service answered.
   */
  async problem(): Promise<string | null> {
    const folder = `hexis-check/${randomUUID()}/`;
    const key = `${folder}object`;
    const bytes = Buffer.from('hexis', 'utf-8');
    const said = (err: unknown): string => {
      const { name, message } = err as { name?: string; message?: string };
      return [name, message].filter(Boolean).join(': ') || 'The bucket could not be reached.';
    };
    let put = false;
    let problem: string | null = null;
    try {
      await this.put(key, bytes);
      put = true;
      const back = await this.get(key, null);
      if (!back?.equals(bytes)) problem = 'The bucket did not answer the object that was just put there.';
    } catch (err) {
      problem = said(err);
    }
    // Whatever the read said, the object put for the check does not stay.
    if (put) {
      try {
        await this.purge(folder);
      } catch (err) {
        problem ??= said(err);
      }
    }
    return problem;
  }
}
