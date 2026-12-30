import { randomBytes } from 'node:crypto';
import {
  CreateBucketCommand,
  GetBucketCorsCommand,
  GetBucketLifecycleConfigurationCommand,
  ListBucketsCommand,
  ListMultipartUploadsCommand,
  PutBucketVersioningCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { beforeAll, describe, expect, it } from 'vitest';
import { eventually } from '../../../__tests__/eventually.js';
import { FileStorage, S3ObjectStore, UPLOAD_PART_BYTES, s3ConfigFromEnv, type S3Config } from '../index.js';

/**
 * The file storage against a real server that speaks S3 and is not AWS, as
 * most deployments will have one. CI starts it (`.github/workflows/test.yml`);
 * without `S3_TEST_ENDPOINT` these are skipped. Two buckets are made for each
 * run: one that keeps versions and one that keeps none.
 */
const ENDPOINT = process.env.S3_TEST_ENDPOINT;

describe.skipIf(!ENDPOINT)('a bucket of a server that speaks S3', () => {
  const run = randomBytes(6).toString('hex');
  const plain = `hexis-plain-${run}`;
  const versioned = `hexis-versioned-${run}`;
  const configOf = (bucket: string, prefix = ''): S3Config =>
    s3ConfigFromEnv(
      {
        S3_BUCKET: bucket,
        S3_ENDPOINT: ENDPOINT,
        S3_ACCESS_KEY_ID: process.env.S3_TEST_ACCESS_KEY_ID,
        S3_SECRET_ACCESS_KEY: process.env.S3_TEST_SECRET_ACCESS_KEY,
      },
      prefix,
    )!;

  beforeAll(async () => {
    const admin = new S3Client({
      region: 'us-east-1',
      endpoint: ENDPOINT,
      forcePathStyle: true,
      credentials: { accessKeyId: process.env.S3_TEST_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_TEST_SECRET_ACCESS_KEY! },
    });
    try {
      // The server was started a moment ago: a request that changes nothing waits for it.
      await eventually('the S3 server', () => admin.send(new ListBucketsCommand({})).then(() => true, () => false));
      await admin.send(new CreateBucketCommand({ Bucket: plain }));
      await admin.send(new CreateBucketCommand({ Bucket: versioned }));
      await admin.send(new PutBucketVersioningCommand({ Bucket: versioned, VersioningConfiguration: { Status: 'Enabled' } }));
    } finally {
      admin.destroy();
    }
  }, 120_000);

  it('puts an object, and reads it whole and from its start', async () => {
    const store = new S3ObjectStore(configOf(plain));
    const bytes = randomBytes(5000);
    expect(await store.put('space/a', bytes)).toEqual({ version: null });
    expect((await store.get('space/a', null))!.equals(bytes)).toBe(true);
    expect((await store.get('space/a', null, 16))!.equals(bytes.subarray(0, 16))).toBe(true);
    expect((await store.get('space/a', null, 50_000))!.equals(bytes)).toBe(true);
  });

  it('answers null for an object that is not there, and removes one', async () => {
    const store = new S3ObjectStore(configOf(plain));
    expect(await store.get('space/never', null)).toBeNull();
    await store.put('space/b', Buffer.from('here'));
    await store.remove('space/b');
    expect(await store.get('space/b', null)).toBeNull();
    await store.remove('space/b');
  });

  it('keeps an empty file', async () => {
    const store = new S3ObjectStore(configOf(plain));
    await store.put('space/empty', Buffer.alloc(0));
    expect((await store.get('space/empty', null))!.byteLength).toBe(0);
    expect((await store.get('space/empty', null, 16))!.byteLength).toBe(0);
  });

  it('puts every key under the prefix, so one bucket serves several deployments', async () => {
    const one = new S3ObjectStore(configOf(plain, 'one'));
    const two = new S3ObjectStore(configOf(plain, 'two/deep'));
    await one.put('space/c', Buffer.from('of one'));
    expect(await two.get('space/c', null)).toBeNull();
    expect((await new S3ObjectStore(configOf(plain)).get('one/space/c', null))!.toString()).toBe('of one');
  });

  it('gives a link the bucket itself answers the object at, as what the link says, and no other object', async () => {
    const store = new S3ObjectStore(configOf(plain, 'tenant'));
    const bytes = randomBytes(3000);
    await store.put('space/linked', bytes);
    await store.put('space/other', Buffer.from('another object'));
    const as = { contentType: 'image/png', disposition: 'attachment; filename="q3.png"', seconds: 60 };
    const link = await store.link('space/linked', null, as);
    // Every link starts with the base, which names this deployment's folder and ends there.
    const base = await store.linkBase();
    expect(base.endsWith('/tenant/')).toBe(true);
    expect(link.startsWith(`${base}space/linked?`)).toBe(true);
    // Fetched with no credentials but the link itself.
    const got = await fetch(link);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(got.headers.get('content-disposition')).toBe('attachment; filename="q3.png"');
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);
    // The link is to that object alone: its signature opens no other.
    const elsewhere = await fetch(link.replace('space/linked', 'space/other'));
    expect(elsewhere.status).toBe(403);
    expect((await fetch(`${base}space/linked`)).status).toBe(403);
  });

  it('links one version of an object in a bucket that keeps versions', async () => {
    const store = new S3ObjectStore(configOf(versioned));
    const first = await store.put('space/linked-v', Buffer.from('first'));
    await store.put('space/linked-v', Buffer.from('second'));
    const as = { contentType: 'text/plain', disposition: 'attachment', seconds: 60 };
    expect(await (await fetch(await store.link('space/linked-v', first.version, as))).text()).toBe('first');
    expect(await (await fetch(await store.link('space/linked-v', null, as))).text()).toBe('second');
  });

  it('in a bucket that keeps versions, each put is a version that is still read by its id', async () => {
    const store = new S3ObjectStore(configOf(versioned));
    const first = await store.put('space/v', Buffer.from('first'));
    const second = await store.put('space/v', Buffer.from('second'));
    expect(first.version).not.toBeNull();
    expect(second.version).not.toBeNull();
    expect(second.version).not.toBe(first.version);
    expect((await store.get('space/v', first.version))!.toString()).toBe('first');
    expect((await store.get('space/v', second.version))!.toString()).toBe('second');
    expect((await store.get('space/v', null))!.toString()).toBe('second');
  });

  it('the file storage keeps a file’s saves as versions of one object there, and as objects of their own in the other', async () => {
    const space = '11111111-1111-4111-8111-111111111111';
    const kept = new FileStorage(new S3ObjectStore(configOf(versioned)));
    const one = await kept.keep(space, Buffer.from('one'), null, true);
    const two = await kept.keep(space, Buffer.from('two'), one, true);
    expect(two.key).toBe(one.key);
    expect((await kept.bytesOf(one)).toString()).toBe('one');
    expect((await kept.bytesOf(two)).toString()).toBe('two');

    const replaced = new FileStorage(new S3ObjectStore(configOf(plain)));
    const a = await replaced.keep(space, Buffer.from('a'), null, true);
    const b = await replaced.keep(space, Buffer.from('b'), a, true);
    expect(b.key).not.toBe(a.key);
    await replaced.forget(space, a);
    await expect(replaced.bytesOf(a)).rejects.toMatchObject({ status: 410 });
    expect((await replaced.bytesOf(b)).toString()).toBe('b');
  });

  it.each([
    ['keeps versions', () => versioned],
    ['keeps none', () => plain],
  ])('removes a file for good from a bucket that %s: every state and version of it, and nothing else', async (_name, bucket) => {
    const space = '33333333-3333-4333-8333-333333333333';
    const storage = new FileStorage(new S3ObjectStore(configOf(bucket())));
    const one = await storage.keep(space, Buffer.from('one'), null, true);
    const two = await storage.keep(space, Buffer.from('two'), one, true);
    const draft = await storage.keep(space, Buffer.from('in a draft'), two, false);
    const other = await storage.keep(space, Buffer.from('another file'), null, true);

    await storage.purge(space, two);
    await expect(storage.bytesOf(two)).rejects.toMatchObject({ status: 410 });
    await expect(storage.bytesOf(draft)).rejects.toMatchObject({ status: 410 });
    // The earlier version too, where the bucket kept one.
    await expect(storage.bytesOf(one)).rejects.toMatchObject({ status: 410 });
    expect((await storage.bytesOf(other)).toString()).toBe('another file');
  });

  it('says whether a bucket can be used, and what is wrong with one that cannot', async () => {
    expect(await new S3ObjectStore(configOf(plain)).problem()).toBeNull();
    expect(await new S3ObjectStore(configOf(versioned)).problem()).toBeNull();
    expect(await new S3ObjectStore(configOf(`hexis-never-made-${run}`)).problem()).toEqual(expect.any(String));
  });

  /** A client of the bucket as its admin, for reading back what the store did. */
  const adminClient = (): S3Client =>
    new S3Client({
      region: 'us-east-1',
      endpoint: ENDPOINT,
      forcePathStyle: true,
      credentials: { accessKeyId: process.env.S3_TEST_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_TEST_SECRET_ACCESS_KEY! },
    });

  /**
   * Send `bytes` to a part link, as a browser or `curl -T` does: the request's length is the body's.
   * Answers the status, or 0 when the bucket cut the connection before answering (a long refused body).
   */
  const sendPart = async (link: string, bytes: Buffer): Promise<number> =>
    fetch(link, { method: 'PUT', body: new Uint8Array(bytes) }).then(
      (res) => res.status,
      () => 0,
    );

  const unfinishedUploads = async (bucket: string): Promise<number> => {
    const admin = adminClient();
    try {
      return (await admin.send(new ListMultipartUploadsCommand({ Bucket: bucket }))).Uploads?.length ?? 0;
    } finally {
      admin.destroy();
    }
  };

  it('refuses a part longer than its link was signed for', async () => {
    const space = '44444444-4444-4444-8444-444444444444';
    const storage = new FileStorage(new S3ObjectStore(configOf(plain)));
    const { key, uploadId } = await storage.startUpload(space, null);
    const link = await storage.partLink(key, uploadId, 1024, 1, 600);
    // Refused, whether with its 403 or by cutting the connection (`sendPart` answers 0).
    expect([403, 0]).toContain(await sendPart(link, randomBytes(2048)));
    expect(await sendPart(link, randomBytes(1024))).toBe(200);
    await storage.abortUpload(key, uploadId);
  });

  it('joins parts sent out of order and twice into the file that was sent', async () => {
    const space = '55555555-5555-4555-8555-555555555555';
    for (const bucket of [plain, versioned]) {
      const storage = new FileStorage(new S3ObjectStore(configOf(bucket)));
      const file = randomBytes(UPLOAD_PART_BYTES * 2 + 1234);
      const { key, uploadId } = await storage.startUpload(space, null);
      const part = (n: number) => file.subarray((n - 1) * UPLOAD_PART_BYTES, n * UPLOAD_PART_BYTES);
      for (const n of [3, 1, 2, 1]) expect(await sendPart(await storage.partLink(key, uploadId, file.byteLength, n, 600), part(n))).toBe(200);
      const kept = await storage.finishUpload(key, uploadId, file.byteLength);
      expect(kept).toMatchObject({ key, size: file.byteLength, sha256: null });
      expect((await storage.bytesOf(kept)).equals(file)).toBe(true);
      // The upload is over: an address still within its hour takes nothing more.
      expect(await sendPart(await storage.partLink(key, uploadId, file.byteLength, 3, 600), part(3))).toBe(404);
    }
  }, 120_000);

  it('aborts an upload whose parts do not add up to the declared size', async () => {
    const space = '66666666-6666-4666-8666-666666666666';
    const bucket = `hexis-incomplete-${run}`;
    const admin = adminClient();
    await admin.send(new CreateBucketCommand({ Bucket: bucket }));
    admin.destroy();
    const storage = new FileStorage(new S3ObjectStore(configOf(bucket)));
    const size = UPLOAD_PART_BYTES + 10;
    const { key, uploadId } = await storage.startUpload(space, null);
    // Part 2 never arrives; a part 1 longer than signed for was refused by the bucket itself.
    expect([403, 0]).toContain(await sendPart(await storage.partLink(key, uploadId, size, 1, 600), randomBytes(UPLOAD_PART_BYTES + 1)));
    expect(await unfinishedUploads(bucket)).toBe(1);
    await expect(storage.finishUpload(key, uploadId, size)).rejects.toMatchObject({ status: 400, payload: { kind: 'stored-file-incomplete' } });
    expect(await unfinishedUploads(bucket)).toBe(0);
    await expect(storage.bytesOf({ key, version: null, sha256: null, size })).rejects.toMatchObject({ status: 410 });
  }, 120_000);

  it('answers a range through its link, as a cut download resumes', async () => {
    const store = new S3ObjectStore(configOf(plain));
    const bytes = randomBytes(3000);
    await store.put('space/ranged', bytes);
    const link = await store.link('space/ranged', null, { contentType: 'application/octet-stream', disposition: 'attachment', seconds: 60 });
    const got = await fetch(link, { headers: { Range: 'bytes=100-199' } });
    expect(got.status).toBe(206);
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes.subarray(100, 200))).toBe(true);
  });

  it('sets the CORS and unfinished-upload rules and reads them back, keeping the bucket’s other rules', async () => {
    const bucket = `hexis-rules-${run}`;
    const admin = adminClient();
    try {
      await admin.send(new CreateBucketCommand({ Bucket: bucket }));
      const store = new S3ObjectStore(configOf(bucket, 'tenant'));
      await store.setUploadRules('https://app.example.com');
      // Saved again, with another address: still one rule of this deployment.
      await store.setUploadRules('https://kb.example.com');
      const cors = (await admin.send(new GetBucketCorsCommand({ Bucket: bucket }))).CORSRules ?? [];
      expect(cors).toHaveLength(1);
      expect(cors[0]).toMatchObject({ AllowedOrigins: ['https://kb.example.com'], ExposeHeaders: ['ETag'] });
      expect(cors[0]!.AllowedMethods).toEqual(expect.arrayContaining(['PUT', 'GET']));
      // Another deployment of the same bucket adds its own, and leaves this one.
      await new S3ObjectStore(configOf(bucket, 'other')).setUploadRules('https://other.example.com');
      expect((await admin.send(new GetBucketCorsCommand({ Bucket: bucket }))).CORSRules).toHaveLength(2);
      // The removal of unfinished uploads, where the service offers lifecycle rules (versitygw does not).
      const lifecycle = await admin.send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket })).then(
        (got) => got.Rules ?? [],
        (err: { name?: string }) => (err.name === 'NotImplemented' ? null : Promise.reject(err)),
      );
      if (lifecycle !== null) {
        expect(lifecycle).toEqual(
          expect.arrayContaining([expect.objectContaining({ Filter: { Prefix: 'tenant/' }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 } })]),
        );
      }
    } finally {
      admin.destroy();
    }
  });
});
