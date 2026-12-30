import { randomUUID } from 'node:crypto';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetBucketCorsCommand,
  GetBucketLifecycleConfigurationCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutBucketCorsCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type CORSRule,
  type LifecycleRule,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { ObjectLinkAnswer, ObjectStore, UploadedPart } from './object-store.contract.js';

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

/** The most megabytes `S3_MIN_FILE_MB` may name: a file below it may be text kept in the space, and read whole. */
export const STORED_FILE_SIZE_SETTING_MAX_MB = 2048;

/**
 * The most megabytes `S3_MAX_FILE_MB` may name: 20 GB. A file of the bucket
 * is sent there in parts by the client and never passes through this server,
 * so this is no limit of its memory.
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
 * `minBytes`: from what size on a text file goes to the bucket
 * (`S3_MIN_FILE_MB`; `placeFor`). `maxBytes`: the most one file may be
 * (`S3_MAX_FILE_MB`).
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

/** The version a write answered, or null: a bucket whose versions were switched off again answers the word `null`. */
const versionOf = (version: string | undefined): string | null => (version === undefined || version === '' || version === 'null' ? null : version);

/** A bucket that has no rules of that kind yet answers so with an error of its own name. */
const isNoRules = (err: unknown): boolean => {
  const name = (err as { name?: string }).name;
  return name === 'NoSuchCORSConfiguration' || name === 'NoSuchLifecycleConfiguration';
};

/**
 * A bucket of any service that speaks S3. A save and a read use only what
 * every such service answers: put, get and delete of one object. Whether the
 * bucket keeps versions is read from what a put answers, so nothing is asked
 * that a service may not have. Only a permanent removal (`purge`) lists.
 */
export class S3ObjectStore implements ObjectStore {
  private readonly client: S3Client;

  constructor(private readonly config: S3Config) {
    this.client = new S3Client({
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
    // A version already gone is removed: a retried cleanup succeeds.
    await this.client.send(new DeleteObjectCommand({ ...this.at(key), ...(version === undefined ? {} : { VersionId: version }) })).catch((err: unknown) => {
      if (!isAbsent(err)) throw err;
    });
  }

  async startUpload(key: string): Promise<string> {
    const { UploadId } = await this.client.send(new CreateMultipartUploadCommand(this.at(key)));
    if (!UploadId) throw new Error(`The bucket did not open an upload in parts for the object at ${key}.`);
    return UploadId;
  }

  /**
   * Signed by this server alone. The length is a signed header, so the
   * bucket refuses a part of any other length (403), and the part number is
   * in the signed address.
   */
  partLink(key: string, uploadId: string, part: number, bytes: number, seconds: number): Promise<string> {
    return getSignedUrl(this.client, new UploadPartCommand({ ...this.at(key), UploadId: uploadId, PartNumber: part, ContentLength: bytes }), {
      expiresIn: seconds,
      signableHeaders: new Set(['content-length']),
    });
  }

  async listParts(key: string, uploadId: string): Promise<UploadedPart[]> {
    const parts: UploadedPart[] = [];
    let PartNumberMarker: string | undefined;
    for (;;) {
      const page = await this.client.send(new ListPartsCommand({ ...this.at(key), UploadId: uploadId, PartNumberMarker }));
      for (const one of page.Parts ?? []) {
        if (one.PartNumber === undefined || one.ETag === undefined) continue;
        parts.push({ part: one.PartNumber, bytes: one.Size ?? 0, etag: one.ETag });
      }
      if (!page.IsTruncated) return parts;
      const next = page.NextPartNumberMarker;
      // A page that says there is more and names no next place would be asked for again and again.
      if (next === undefined || String(next) === PartNumberMarker) throw new Error(`The bucket listed the parts of ${key} without saying where the next page starts.`);
      PartNumberMarker = String(next);
    }
  }

  async completeUpload(key: string, uploadId: string, parts: readonly UploadedPart[]): Promise<{ version: string | null }> {
    const joined = await this.client.send(
      new CompleteMultipartUploadCommand({
        ...this.at(key),
        UploadId: uploadId,
        MultipartUpload: { Parts: parts.map((one) => ({ PartNumber: one.part, ETag: one.etag })) },
      }),
    );
    return { version: versionOf(joined.VersionId) };
  }

  async abortUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.client.send(new AbortMultipartUploadCommand({ ...this.at(key), UploadId: uploadId }));
    } catch (err) {
      if (!isAbsent(err)) throw err;
    }
  }

  /**
   * Set the bucket's rules an upload from a browser needs: `PUT`, `GET` and
   * `HEAD` from `origin` with `ETag` readable (CORS), and the removal of an
   * unfinished upload after one day.
   *
   * Each rule under an id of this deployment's folder, put in place of the
   * one with that id: the bucket's other rules, of the admin or of another
   * deployment sharing the bucket, stay as they are. A service that offers
   * no lifecycle rules (versitygw) gets none: an upload nobody applies is
   * still dropped when its token expires. `cancel`: once it aborts, no
   * further request is sent.
   *
   * Both are read before either is set, so a service that refuses a read is
   * left as it was. A failure between the two sets leaves the CORS rule: it
   * opens nothing without a signed link, and the next save puts it in place
   * again. It is not taken back, since that could undo the next save's.
   */
  async setUploadRules(origin: string, cancel?: AbortSignal): Promise<void> {
    const asked = { abortSignal: cancel };
    const Bucket = this.config.bucket;
    const id = `hexis-uploads${this.config.prefix ? `-${this.config.prefix.replace(/\/+$/, '')}` : ''}`;
    const cors = await this.client.send(new GetBucketCorsCommand({ Bucket }), asked).then(
      (got) => got.CORSRules ?? [],
      (err: unknown) => (isNoRules(err) ? [] : Promise.reject(err)),
    );
    const lifecycle = await this.client.send(new GetBucketLifecycleConfigurationCommand({ Bucket }), asked).then(
      (got) => got.Rules ?? [],
      (err: unknown) => (isNoRules(err) ? [] : isNotOffered(err) ? null : Promise.reject(err)),
    );
    const corsRule: CORSRule = {
      ID: id,
      AllowedOrigins: [origin],
      AllowedMethods: ['PUT', 'GET', 'HEAD'],
      AllowedHeaders: ['*'],
      ExposeHeaders: ['ETag'],
      MaxAgeSeconds: 3600,
    };
    await this.client.send(new PutBucketCorsCommand({ Bucket, CORSConfiguration: { CORSRules: [...cors.filter((rule) => rule.ID !== id), corsRule] } }), asked);
    if (lifecycle === null) return;
    const cleanup: LifecycleRule = {
      ID: id,
      Status: 'Enabled',
      Filter: { Prefix: this.config.prefix },
      AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
    };
    await this.client.send(
      new PutBucketLifecycleConfigurationCommand({ Bucket, LifecycleConfiguration: { Rules: [...lifecycle.filter((rule) => rule.ID !== id), cleanup] } }),
      asked,
    );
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
