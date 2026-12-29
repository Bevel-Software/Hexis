import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemoryObjectStore } from '../../../__tests__/memory-object-store.js';
import {
  FileStorage,
  STORED_FILE_IN_MEMORY_MAX_BYTES,
  StoredFileError,
  followed,
  s3ConfigFromEnv,
  startsLikeStoredFile,
  storedFileAddress,
  storedFileOf,
  storedFileSizesFromEnv,
  storedFileText,
} from '../index.js';

const SPACE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const bytes = (text: string) => Buffer.from(text, 'utf-8');

describe('the address of a stored file', () => {
  const file = { key: `${SPACE}/abc`, version: "v/1+x=!'()*", sha256: 'a'.repeat(64), size: 12 };

  it('is one line that names the object, its version, and the hash and size of the file', () => {
    expect(storedFileAddress(file)).toBe(`hexis-file://${SPACE}/abc?sha256=${'a'.repeat(64)}&size=12&version=v%2F1%2Bx%3D!'()*`);
    expect(storedFileText(file)).toBe(`${storedFileAddress(file)}\n`);
    expect(storedFileAddress({ ...file, version: null })).toBe(`hexis-file://${SPACE}/abc?sha256=${'a'.repeat(64)}&size=12`);
  });

  it('is read back from text and from bytes, with or without its line end', () => {
    expect(storedFileOf(storedFileText(file))).toEqual(file);
    expect(storedFileOf(storedFileAddress(file))).toEqual(file);
    expect(storedFileOf(bytes(storedFileText(file)))).toEqual(file);
    expect(storedFileOf(storedFileAddress({ ...file, version: null }))).toEqual({ ...file, version: null });
  });

  it('is nothing else: other text, text around it, a second line, a bad hash', () => {
    const address = storedFileAddress(file);
    for (const not of ['', '# A page\n', ` ${address}`, `${address}\n\n`, `${address}\nmore`, address.replace('a'.repeat(64), 'a'.repeat(63)), 'hexis-file://nokey?sha256=x&size=1']) {
      expect(storedFileOf(not), not).toBeNull();
    }
    // A key that walks out of its space is no key.
    expect(storedFileOf(address.replace(`${SPACE}/abc`, `${SPACE}/../other/abc`))).toBeNull();
    expect(storedFileOf(address.replace(`${SPACE}/abc`, `${SPACE}/./abc`))).toBeNull();
    expect(storedFileOf(null)).toBeNull();
    expect(storedFileOf(Buffer.alloc(5000, 'h'))).toBeNull();
  });

  it('is known from a file’s first bytes', () => {
    expect(startsLikeStoredFile(bytes('hexis-file://abc'))).toBe(true);
    expect(startsLikeStoredFile(bytes('hexis'))).toBe(true);
    expect(startsLikeStoredFile(bytes('# hexis-file://'))).toBe(false);
    expect(startsLikeStoredFile(Buffer.alloc(0))).toBe(false);
  });
});

describe('the file storage', () => {
  it('takes every file that is not text of a space kept in the database, and only a large one of a space in a repository', () => {
    const storage = new FileStorage(new MemoryObjectStore(true), 1000);
    expect(storage.takes(1, false)).toBe(true);
    expect(storage.takes(999, true)).toBe(false);
    expect(storage.takes(1000, true)).toBe(true);
  });

  it('keeps a file under the id of its space, and reads it back whole or from its start', async () => {
    const bucket = new MemoryObjectStore(true);
    const storage = new FileStorage(bucket);
    const file = await storage.keep(SPACE, bytes('the first'), null, true);
    expect(file).toMatchObject({ version: 'v1', size: 9 });
    expect(file.key.startsWith(`${SPACE}/`)).toBe(true);
    expect((await storage.bytesOf(file)).toString()).toBe('the first');
    expect((await storage.bytesOf(file, 3)).toString()).toBe('the');
  });

  it('in a bucket that keeps versions, a new save on the default branch is a new version of the same object', async () => {
    const bucket = new MemoryObjectStore(true);
    const storage = new FileStorage(bucket);
    const one = await storage.keep(SPACE, bytes('one'), null, true);
    const two = await storage.keep(SPACE, bytes('two'), one, true);
    expect(two.key).toBe(one.key);
    expect(two.version).not.toBe(one.version);
    expect((await storage.bytesOf(one)).toString()).toBe('one');
    expect((await storage.bytesOf(two)).toString()).toBe('two');
    // Nothing goes when the file moves on: the bucket's own rules decide how long a version stays.
    await storage.forget(SPACE, one);
    expect((await storage.bytesOf(one)).toString()).toBe('one');
  });

  it('a save in a draft gets an object of its own, so the default branch’s stays the latest version of its object', async () => {
    const bucket = new MemoryObjectStore(true);
    const storage = new FileStorage(bucket);
    const one = await storage.keep(SPACE, bytes('one'), null, true);
    const draft = await storage.keep(SPACE, bytes('in a draft'), one, false);
    expect(draft.key).not.toBe(one.key);
    expect(bucket.objects.get(one.key)).toHaveLength(1);
  });

  it('in a bucket that keeps no versions, each save is a new object and the one it replaces goes', async () => {
    const bucket = new MemoryObjectStore(false);
    const storage = new FileStorage(bucket);
    const one = await storage.keep(SPACE, bytes('one'), null, true);
    const two = await storage.keep(SPACE, bytes('two'), one, true);
    expect(one.version).toBeNull();
    expect(two.key).not.toBe(one.key);
    // Until the change is saved, both are there: nothing was written over.
    expect((await storage.bytesOf(one)).toString()).toBe('one');
    await storage.forget(SPACE, one);
    expect(bucket.keys()).toEqual([two.key]);
    await expect(storage.bytesOf(one)).rejects.toMatchObject({ status: 410, payload: { kind: 'stored-file-gone' } });
  });

  it('puts the same bytes once', async () => {
    const bucket = new MemoryObjectStore(true);
    const storage = new FileStorage(bucket);
    const one = await storage.keep(SPACE, bytes('same'), null, true);
    expect(await storage.keep(SPACE, bytes('same'), one, true)).toEqual(one);
    expect(bucket.objects.get(one.key)).toHaveLength(1);
  });

  it('never writes to, or removes, the object of another space', async () => {
    const bucket = new MemoryObjectStore(false);
    const storage = new FileStorage(bucket);
    const theirs = await storage.keep(OTHER, bytes('theirs'), null, true);
    const mine = await storage.keep(SPACE, bytes('theirs'), theirs, true);
    expect(mine.key.startsWith(`${SPACE}/`)).toBe(true);
    await storage.forget(SPACE, theirs);
    expect((await storage.bytesOf(theirs)).toString()).toBe('theirs');
  });
});

describe('a file kept from this server’s disk', () => {
  /** `content` in a file of its own, for as long as `use` runs. */
  const onDisk = async <T>(content: Buffer, use: (file: { path: string; size: number }) => Promise<T>): Promise<T> => {
    const dir = await mkdtemp(join(tmpdir(), 'hexis-kept-'));
    try {
      const path = join(dir, 'file');
      await writeFile(path, content);
      return await use({ path, size: content.byteLength });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  it('is the same stored file as its bytes kept from memory would be', async () => {
    const store = new MemoryObjectStore(false);
    const storage = new FileStorage(store, 1);
    const content = Buffer.from('a master, far larger in life');
    const fromDisk = await onDisk(content, (file) => storage.keepFile(SPACE, file, null, true));
    const fromMemory = await new FileStorage(new MemoryObjectStore(false), 1).keep(SPACE, content, null, true);
    expect({ sha256: fromDisk.sha256, size: fromDisk.size, version: fromDisk.version }).toEqual({ sha256: fromMemory.sha256, size: fromMemory.size, version: fromMemory.version });
    expect(fromDisk.key.startsWith(`${SPACE}/`)).toBe(true);
    expect((await storage.bytesOf(fromDisk)).equals(content)).toBe(true);
  });

  it('keeps the id of the file it replaces, and puts the same bytes once', async () => {
    const store = new MemoryObjectStore(false);
    const storage = new FileStorage(store, 1);
    const first = await onDisk(bytes('one'), (file) => storage.keepFile(SPACE, file, null, true));
    const second = await onDisk(bytes('two'), (file) => storage.keepFile(SPACE, file, first, true));
    expect(second.key.split('/')[1]).toBe(first.key.split('/')[1]);
    expect(second.key).not.toBe(first.key);
    const again = await onDisk(bytes('two'), (file) => storage.keepFile(SPACE, file, second, true));
    expect(again).toEqual(second);
    expect(store.keys()).toHaveLength(2);
  });

  it('lets its address be written until the write is settled, and no other address', async () => {
    const storage = new FileStorage(new MemoryObjectStore(false), 1);
    const kept = await onDisk(bytes('one'), (file) => storage.keepFile(SPACE, file, null, true));
    const fromMemory = await storage.keep(SPACE, bytes('another'), null, true);
    expect(storage.placing(bytes(storedFileText(kept)))).toEqual(kept);
    expect(storage.placing(bytes(storedFileText(fromMemory)))).toBeNull();
    expect(storage.placing(bytes('# A page\n'))).toBeNull();
    expect(storage.placing(Buffer.alloc(100_000, 'h'))).toBeNull();
    storage.settle(kept);
    expect(storage.placing(bytes(storedFileText(kept)))).toBeNull();
  });

  it('is not put when the file no longer holds what it was measured at', async () => {
    const store = new MemoryObjectStore(false);
    const storage = new FileStorage(store, 1);
    await expect(onDisk(bytes('four'), (file) => storage.keepFile(SPACE, { ...file, size: 400 }, null, true))).rejects.toThrow(/no longer holds/);
    expect(store.keys()).toEqual([]);
  });
});

describe('a stored file larger than is read into memory', () => {
  const large = { key: `${SPACE}/file/state`, version: null, sha256: 'a'.repeat(64), size: STORED_FILE_IN_MEMORY_MAX_BYTES + 1 };

  it('is refused whole, in words that say how to get it, and read from its start', async () => {
    const store = new MemoryObjectStore(false);
    await store.put(large.key, bytes('the first bytes'));
    const storage = new FileStorage(store, 1);
    await expect(storage.bytesOf(large)).rejects.toMatchObject({ status: 413, payload: { kind: 'stored-file-too-large' } });
    await expect(storage.bytesOf(large)).rejects.toThrow(/Download it/);
    expect((await storage.bytesOf(large, 9)).toString()).toBe('the first');
    // One at the limit is read as before.
    await store.put(`${SPACE}/file/other`, bytes('whole'));
    expect((await storage.bytesOf({ ...large, key: `${SPACE}/file/other`, size: STORED_FILE_IN_MEMORY_MAX_BYTES })).toString()).toBe('whole');
  });
});

describe('an address met by a reader', () => {
  const storage = new FileStorage(new MemoryObjectStore(true));
  const address = bytes(storedFileText({ key: `${SPACE}/abc`, version: null, sha256: 'b'.repeat(64), size: 3 }));

  it('is followed in the space it was saved in', () => {
    expect(followed(storage, SPACE, address)).toMatchObject({ key: `${SPACE}/abc` });
  });

  it('is text like any other in another space, in no space, and when the bytes are no address', () => {
    expect(followed(storage, OTHER, address)).toBeNull();
    expect(followed(storage, null, address)).toBeNull();
    expect(followed(storage, SPACE, bytes('# A page\n'))).toBeNull();
  });

  it('says what is missing on a deployment with no file storage', () => {
    expect(() => followed(null, SPACE, address)).toThrow(StoredFileError);
    expect(() => followed(null, SPACE, address)).toThrow(/not available.*Object storage/);
    expect(followed(null, SPACE, bytes('plain'))).toBeNull();
  });
});

describe('the file storage from the environment', () => {
  it('is off when no bucket is named', () => {
    expect(s3ConfigFromEnv({}, 'acme')).toBeNull();
    expect(s3ConfigFromEnv({ S3_BUCKET: '  ', S3_ENDPOINT: 'https://s3.example.com' }, 'acme')).toBeNull();
  });

  it('is AWS by default: its region, the bucket in the host name, the credentials the SDK finds', () => {
    expect(s3ConfigFromEnv({ S3_BUCKET: 'files' }, 'acme')).toEqual({
      bucket: 'files',
      endpoint: undefined,
      region: 'us-east-1',
      accessKeyId: undefined,
      secretAccessKey: undefined,
      forcePathStyle: false,
      prefix: 'acme/',
    });
  });

  it('is any service that speaks S3 when an address is given: the bucket in the path, unless said otherwise', () => {
    const env = { S3_BUCKET: 'files', S3_ENDPOINT: 'https://minio.example.com', S3_REGION: 'eu-central', S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret' };
    expect(s3ConfigFromEnv(env, 'acme')).toEqual({
      bucket: 'files',
      endpoint: 'https://minio.example.com',
      region: 'eu-central',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      forcePathStyle: true,
      prefix: 'acme/',
    });
    expect(s3ConfigFromEnv({ ...env, S3_FORCE_PATH_STYLE: 'false' }, 'acme')?.forcePathStyle).toBe(false);
    // The folder is the deployment's own: a variable of the old name changes nothing.
    expect(s3ConfigFromEnv({ ...env, S3_PREFIX: 'elsewhere' }, 'acme')?.prefix).toBe('acme/');
  });

  it('refuses half a pair of keys, and a size that is no number', () => {
    expect(() => s3ConfigFromEnv({ S3_BUCKET: 'files', S3_ACCESS_KEY_ID: 'id' }, 'acme')).toThrow(/set together/);
    expect(() => storedFileSizesFromEnv({ S3_MIN_FILE_MB: '1MB' })).toThrow(/megabytes/);
    expect(storedFileSizesFromEnv({ S3_MAX_FILE_MB: '51200' }).maxBytes).toBe(51_200 * 1024 * 1024);
    expect(() => storedFileSizesFromEnv({ S3_MAX_FILE_MB: '51201' })).toThrow(/At most 51200 MB/);
  });

  it('reads the sizes in megabytes, and names none for a default', () => {
    expect(storedFileSizesFromEnv({ S3_MIN_FILE_MB: '0.5', S3_MAX_FILE_MB: '200' })).toEqual({ minBytes: 512 * 1024, maxBytes: 200 * 1024 * 1024 });
    expect(storedFileSizesFromEnv({})).toEqual({ minBytes: undefined, maxBytes: undefined });
    // With none named, one file may be 100 MB.
    expect(new FileStorage(new MemoryObjectStore(true)).maxBytes).toBe(100 * 1024 * 1024);
  });
});

describe('a stored file deleted permanently', () => {
  it('goes with every version and every draft’s state of it, and no other file does', async () => {
    const bucket = new MemoryObjectStore(true);
    const storage = new FileStorage(bucket);
    const one = await storage.keep(SPACE, bytes('one'), null, true);
    const two = await storage.keep(SPACE, bytes('two'), one, true);
    const draft = await storage.keep(SPACE, bytes('in a draft'), two, false);
    const other = await storage.keep(SPACE, bytes('another file'), null, true);
    // Every state of the one file is under one id of its own.
    expect(draft.key.split('/').slice(0, 2)).toEqual(two.key.split('/').slice(0, 2));
    expect(other.key.split('/')[1]).not.toBe(two.key.split('/')[1]);

    await storage.purge(SPACE, two);
    for (const gone of [one, two, draft]) {
      await expect(storage.bytesOf(gone)).rejects.toMatchObject({ status: 410, message: expect.stringContaining('no longer available') });
    }
    expect((await storage.bytesOf(other)).toString()).toBe('another file');
  });

  it('goes with every other file of its space when the space is gone for good, and no other space loses one', async () => {
    const bucket = new MemoryObjectStore(true);
    const storage = new FileStorage(bucket);
    const one = await storage.keep(SPACE, bytes('one'), null, true);
    const two = await storage.keep(SPACE, bytes('two'), null, false);
    const elsewhere = await storage.keep(OTHER, bytes('of another space'), null, true);
    await storage.purgeSpace(SPACE);
    for (const gone of [one, two]) await expect(storage.bytesOf(gone)).rejects.toMatchObject({ status: 410 });
    expect((await storage.bytesOf(elsewhere)).toString()).toBe('of another space');
  });

  it('is not removed through an address of another space', async () => {
    const bucket = new MemoryObjectStore(false);
    const storage = new FileStorage(bucket);
    const file = await storage.keep(SPACE, bytes('kept'), null, true);
    await storage.purge(OTHER, file);
    expect((await storage.bytesOf(file)).toString()).toBe('kept');
  });
});
