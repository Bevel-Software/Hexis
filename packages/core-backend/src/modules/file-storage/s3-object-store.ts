import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { ObjectStore } from './object-store.contract.js';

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
 */
export function s3ConfigFromEnv(env: Record<string, string | undefined>): S3Config | null {
  const bucket = env.S3_BUCKET?.trim();
  if (!bucket) return null;
  const endpoint = env.S3_ENDPOINT?.trim() || undefined;
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim() || undefined;
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim() || undefined;
  if ((accessKeyId === undefined) !== (secretAccessKey === undefined)) {
    throw new Error('S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are set together, or neither is.');
  }
  const style = env.S3_FORCE_PATH_STYLE?.trim().toLowerCase();
  const prefix = (env.S3_PREFIX?.trim() ?? '').replace(/^\/+|\/+$/g, '');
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

/** From what size on a file that is not text goes to the bucket (`S3_MIN_FILE_BYTES`); undefined for the default. */
export function storedFileMinBytesFromEnv(env: Record<string, string | undefined>): number | undefined {
  const raw = env.S3_MIN_FILE_BYTES?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) throw new Error(`S3_MIN_FILE_BYTES must be a whole number of bytes, not "${raw}".`);
  return Number(raw);
}

const isAbsent = (err: unknown): boolean => {
  const { name, $metadata } = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  // A bucket that is not there is a wrong setting, never a file that is gone.
  if (name === 'NoSuchBucket') return false;
  return name === 'NoSuchKey' || name === 'NoSuchVersion' || name === 'NotFound' || $metadata?.httpStatusCode === 404;
};

/**
 * A bucket of any service that speaks S3. Only what every such service
 * answers is used: put, get and delete of one object. Whether the bucket
 * keeps versions is read from what a put answers, so nothing is asked that a
 * service may not have.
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
    // A bucket whose versions were switched off again answers the word `null`.
    const version = put.VersionId;
    return { version: version === undefined || version === '' || version === 'null' ? null : version };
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

  async remove(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand(this.at(key)));
  }
}
