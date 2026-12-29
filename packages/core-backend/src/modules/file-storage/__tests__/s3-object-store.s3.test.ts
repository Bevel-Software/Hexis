import { createHash, randomBytes } from 'node:crypto';
import { CreateBucketCommand, ListBucketsCommand, PutBucketVersioningCommand, S3Client } from '@aws-sdk/client-s3';
import { beforeAll, describe, expect, it } from 'vitest';
import { eventually } from '../../../__tests__/eventually.js';
import { FileStorage, S3ObjectStore, s3ConfigFromEnv, type S3Config } from '../index.js';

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

  it.each([
    ['keeps versions', () => versioned],
    ['keeps none', () => plain],
  ])('puts a file in parts as it arrives in a bucket that %s, and reads back what was sent', async (_name, bucket) => {
    const store = new S3ObjectStore(configOf(bucket()));
    // Two parts and a rest, in pieces that do not line up with the parts.
    const piece = randomBytes(1024 * 1024 + 13);
    const pieces = 35;
    const size = piece.byteLength * pieces;
    const sent = createHash('sha256');
    const body = async function* () {
      for (let n = 0; n < pieces; n++) {
        sent.update(piece);
        yield piece;
      }
    };
    const put = await store.putFrom('space/in-parts', body(), size);
    expect(put.version === null).toBe(bucket() === plain);
    const got = (await store.get('space/in-parts', put.version))!;
    expect(got.byteLength).toBe(size);
    expect(createHash('sha256').update(got).digest('hex')).toBe(sent.digest('hex'));
    expect((await store.get('space/in-parts', put.version, 16))!.equals(piece.subarray(0, 16))).toBe(true);
  }, 120_000);

  it('puts no object when the bytes of a file stop coming part-way', async () => {
    const store = new S3ObjectStore(configOf(plain));
    const piece = randomBytes(1024 * 1024);
    const body = async function* () {
      for (let n = 0; n < 40; n++) {
        if (n === 20) throw new Error('the connection broke');
        yield piece;
      }
    };
    await expect(store.putFrom('space/broken', body(), 40 * piece.byteLength)).rejects.toThrow('the connection broke');
    expect(await store.get('space/broken', null)).toBeNull();
  }, 120_000);

  it('the file storage keeps a file as it arrives, and gives it up again from a bucket that keeps versions too', async () => {
    const space = '44444444-4444-4444-8444-444444444444';
    for (const bucket of [versioned, plain]) {
      const storage = new FileStorage(new S3ObjectStore(configOf(bucket)));
      const named = await storage.keep(space, Buffer.from('named'), null, true);
      const piece = randomBytes(1024 * 1024);
      const kept = await storage.keepFrom(space, { size: 20 * piece.byteLength, bytes: async function* () { for (let n = 0; n < 20; n++) yield piece; } }, named);
      expect(kept.size).toBe(20 * piece.byteLength);
      expect((await storage.bytesOf(kept, 8)).equals(piece.subarray(0, 8))).toBe(true);
      await storage.discard(space, kept);
      await expect(storage.bytesOf(kept)).rejects.toMatchObject({ status: 410 });
      expect((await storage.bytesOf(named)).toString()).toBe('named');
    }
  }, 120_000);

  it('says whether a bucket can be used, and what is wrong with one that cannot', async () => {
    expect(await new S3ObjectStore(configOf(plain)).problem()).toBeNull();
    expect(await new S3ObjectStore(configOf(versioned)).problem()).toBeNull();
    expect(await new S3ObjectStore(configOf(`hexis-never-made-${run}`)).problem()).toEqual(expect.any(String));
  });
});
