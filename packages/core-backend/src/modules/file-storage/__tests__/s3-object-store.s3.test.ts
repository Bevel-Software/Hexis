import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CreateBucketCommand, ListBucketsCommand, PutBucketVersioningCommand, S3Client } from '@aws-sdk/client-s3';
import { beforeAll, describe, expect, it } from 'vitest';
import { eventually } from '../../../__tests__/eventually.js';
import { FileStorage, OBJECT_PART_MIN_BYTES, S3ObjectStore, s3ConfigFromEnv, type S3Config } from '../index.js';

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

  it('puts a file from disk in parts, and the object is the file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hexis-parts-'));
    try {
      // Two whole parts and a short last one, at the smallest part S3 takes.
      const content = randomBytes(2 * OBJECT_PART_MIN_BYTES + 1234);
      const path = join(dir, 'file');
      await writeFile(path, content);
      const store = new S3ObjectStore(configOf(plain), OBJECT_PART_MIN_BYTES);
      expect(await store.putFile('space/parts', path, content.byteLength)).toEqual({ version: null });
      expect((await store.get('space/parts', null))!.equals(content)).toBe(true);
      // One that fits a single part is put as any object is.
      await writeFile(path, content.subarray(0, 100));
      await store.putFile('space/one-part', path, 100);
      expect((await store.get('space/one-part', null))!.equals(content.subarray(0, 100))).toBe(true);
      // In a bucket that keeps versions the finished file is one version.
      const versions = new S3ObjectStore(configOf(versioned), OBJECT_PART_MIN_BYTES);
      await writeFile(path, content);
      const { version } = await versions.putFile('space/parts', path, content.byteLength);
      expect(version).toEqual(expect.any(String));
      expect((await versions.get('space/parts', version))!.equals(content)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('puts nothing when a file sent in parts is not the size it was measured at', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hexis-parts-'));
    try {
      const content = randomBytes(OBJECT_PART_MIN_BYTES + 10);
      const path = join(dir, 'file');
      await writeFile(path, content);
      const store = new S3ObjectStore(configOf(plain), OBJECT_PART_MIN_BYTES);
      await expect(store.putFile('space/short', path, content.byteLength + 5)).rejects.toThrow(/no longer holds/);
      await expect(store.putFile('space/long', path, content.byteLength - 5)).rejects.toThrow(/no longer holds/);
      expect(await store.get('space/short', null)).toBeNull();
      expect(await store.get('space/long', null)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('the file storage keeps a file from disk with the hash and size of its bytes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hexis-parts-'));
    try {
      const content = randomBytes(OBJECT_PART_MIN_BYTES + 77);
      const path = join(dir, 'file');
      await writeFile(path, content);
      const storage = new FileStorage(new S3ObjectStore(configOf(plain), OBJECT_PART_MIN_BYTES));
      const kept = await storage.keepFile('space-from-disk', { path, size: content.byteLength }, null, true);
      expect(kept).toMatchObject({ sha256: createHash('sha256').update(content).digest('hex'), size: content.byteLength, version: null });
      expect((await storage.bytesOf(kept)).equals(content)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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
});
