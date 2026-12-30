import { describe, expect, it } from 'vitest';
import { MemoryObjectStore } from '../../../__tests__/memory-object-store.js';
import {
  FileStorage,
  STORED_FILE_ADDRESS_MIN_BYTES,
  STORED_FILE_READ_MAX_BYTES,
  StoredFileError,
  UPLOAD_PART_BYTES,
  contentFitsName,
  followed,
  partBytesOf,
  partCountOf,
  placeFor,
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

  it('names no hash for a file Hexis did not hash, and is read back so', () => {
    const unhashed = { ...file, sha256: null };
    expect(storedFileAddress(unhashed)).toBe(`hexis-file://${SPACE}/abc?size=12&version=v%2F1%2Bx%3D!'()*`);
    expect(storedFileOf(storedFileText(unhashed))).toEqual(unhashed);
  });

  it('is one line that names the object, its version, and the hash and size of the file', () => {
    expect(storedFileAddress(file)).toBe(`hexis-file://${SPACE}/abc?sha256=${'a'.repeat(64)}&size=12&version=v%2F1%2Bx%3D!'()*`);
    expect(storedFileText(file)).toBe(`${storedFileAddress(file)}\n`);
    expect(storedFileAddress({ ...file, version: null })).toBe(`hexis-file://${SPACE}/abc?sha256=${'a'.repeat(64)}&size=12`);
  });

  it('is never shorter than the shortest address its grammar reads', () => {
    const shortest = storedFileAddress({ key: 'a/b', version: null, sha256: null, size: 0 });
    expect(storedFileOf(shortest)).toEqual({ key: 'a/b', version: null, sha256: null, size: 0 });
    expect(shortest.length).toBe(STORED_FILE_ADDRESS_MIN_BYTES);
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
  it('places text below the limit in the space and everything else in the bucket', () => {
    const storage = new FileStorage(new MemoryObjectStore(true), 1000);
    expect(placeFor(storage, 'Notes/a.md', 999)).toBe('space');
    expect(placeFor(storage, 'Notes/a.md', 1000)).toBe('bucket');
    expect(placeFor(storage, 'Data/big.json', 2 * 1024 ** 3)).toBe('bucket');
    expect(placeFor(storage, 'Images/tiny.png', 1)).toBe('bucket');
    expect(placeFor(storage, 'Masters/cover.PSD', 1)).toBe('bucket');
    // Decided by the extension: a name without one is text.
    expect(placeFor(storage, 'Dockerfile', 10)).toBe('space');
    // Subtitles are text, and so is a name that is only a dot and a word, as the file that keeps an empty folder.
    for (const path of ['Film/en.srt', 'Film/en.vtt', 'Empty/.gitkeep', '.gitignore', '.editorconfig', 'Templates/Node.gitignore', 'Templates/base.bevelignore']) expect(placeFor(storage, path, 10), path).toBe('space');
    // A space that holds less text than the limit: what it cannot hold goes to the bucket.
    expect(placeFor(storage, 'Notes/a.md', 501, 500)).toBe('bucket');
    expect(placeFor(storage, 'Notes/a.md', 500, 500)).toBe('space');
  });

  it('places everything in the space without a bucket', () => {
    for (const path of ['Notes/a.md', 'Images/tiny.png', 'Data/big.json']) expect(placeFor(null, path, 2 * 1024 ** 3)).toBe('space');
  });

  it('keeps a text file below 10 MB in the space by default', () => {
    const storage = new FileStorage(new MemoryObjectStore(true));
    expect(placeFor(storage, 'a.md', 10 * 1024 * 1024 - 1)).toBe('space');
    expect(placeFor(storage, 'a.md', 10 * 1024 * 1024)).toBe('bucket');
  });

  it('refuses to read a file larger than is read at once, and names how it is had', async () => {
    const storage = new FileStorage(new MemoryObjectStore(true));
    const large = { key: `${SPACE}/f/s`, version: null, sha256: null, size: STORED_FILE_READ_MAX_BYTES + 1 };
    await expect(storage.bytesOf(large)).rejects.toMatchObject({
      status: 413,
      payload: { kind: 'stored-file-too-large-to-read' },
      message: expect.stringContaining('request_file_download'),
    });
  });

  it('cuts an upload into parts of 16 MB, the last one smaller', () => {
    expect(UPLOAD_PART_BYTES).toBe(16 * 1024 * 1024);
    expect(partCountOf(3_221_225_472)).toBe(192);
    expect(partCountOf(1)).toBe(1);
    expect(partBytesOf(UPLOAD_PART_BYTES + 5, 1)).toBe(UPLOAD_PART_BYTES);
    expect(partBytesOf(UPLOAD_PART_BYTES + 5, 2)).toBe(5);
  });

  it('finishes an upload from the parts the bucket holds, and drops one that is incomplete', async () => {
    const bucket = new MemoryObjectStore(true);
    const storage = new FileStorage(bucket);
    const size = UPLOAD_PART_BYTES + 3;
    const file = Buffer.alloc(size, 7);
    const one = await storage.startUpload(SPACE, null);
    expect(bucket.sendPart(await storage.partLink(one.key, one.uploadId, size, 2, 60), file.subarray(UPLOAD_PART_BYTES))).toBe(200);
    expect(bucket.sendPart(await storage.partLink(one.key, one.uploadId, size, 1, 60), file.subarray(0, UPLOAD_PART_BYTES))).toBe(200);
    const kept = await storage.finishUpload(one.key, one.uploadId, size);
    expect(kept).toMatchObject({ key: one.key, size, sha256: null });
    expect((await storage.bytesOf(kept)).equals(file)).toBe(true);

    const two = await storage.startUpload(SPACE, null);
    expect(bucket.sendPart(await storage.partLink(two.key, two.uploadId, size, 1, 60), file.subarray(0, UPLOAD_PART_BYTES))).toBe(200);
    await expect(storage.finishUpload(two.key, two.uploadId, size)).rejects.toMatchObject({ status: 400, payload: { kind: 'stored-file-incomplete' } });
    expect(bucket.uploads.size).toBe(0);
    expect(bucket.objects.has(two.key)).toBe(false);
  });

  it('drops an upload whose finishing fails, and answers that failure even when the drop fails too', async () => {
    const size = 3;
    const failing = new MemoryObjectStore(true);
    const storage = new FileStorage(failing);
    const one = await storage.startUpload(SPACE, null);
    expect(failing.sendPart(await storage.partLink(one.key, one.uploadId, size, 1, 60), Buffer.from('abc'))).toBe(200);
    failing.completeUpload = async () => {
      throw new Error('the bucket refused to complete');
    };
    await expect(storage.finishUpload(one.key, one.uploadId, size)).rejects.toThrow('the bucket refused to complete');
    expect(failing.uploads.size).toBe(0);

    const two = await storage.startUpload(SPACE, null);
    failing.abortUpload = async () => {
      throw new Error('the bucket refused to abort');
    };
    await expect(storage.finishUpload(two.key, two.uploadId, size)).rejects.toMatchObject({ status: 400, payload: { kind: 'stored-file-incomplete' } });
  });

  it('keeps every state of one file under its id, an upload too', async () => {
    const storage = new FileStorage(new MemoryObjectStore(true));
    const before = await storage.keep(SPACE, bytes('before'), null, true);
    const { key } = await storage.startUpload(SPACE, before);
    expect(key.split('/')[1]).toBe(before.key.split('/')[1]);
    expect(key).not.toBe(before.key);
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

  it('computes no hash of a file it keeps', async () => {
    const storage = new FileStorage(new MemoryObjectStore(true));
    expect((await storage.keep(SPACE, bytes('same'), null, true)).sha256).toBeNull();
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
    expect(storedFileSizesFromEnv({ S3_MAX_FILE_MB: '20480' }).maxBytes).toBe(20_480 * 1024 * 1024);
    expect(() => storedFileSizesFromEnv({ S3_MAX_FILE_MB: '20481' })).toThrow(/At most 20480 MB/);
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

describe('the first bytes of a file, against its name', () => {
  const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const HTML = Buffer.from('<!DOCTYPE html><script>alert(1)</script>');

  it('takes a file that starts as its kind does, and refuses one that does not', () => {
    expect(contentFitsName('a.png', PNG_HEAD)).toBe(true);
    expect(contentFitsName('a.png', HTML)).toBe(false);
    expect(contentFitsName('cover.psd', Buffer.from('8BPS\u0000\u0001'))).toBe(true);
    expect(contentFitsName('cover.psd', PNG_HEAD)).toBe(false);
    // An Office file is a zip, and one saved with a password an OLE file.
    expect(contentFitsName('plan.xlsx', Buffer.from('PK\u0003\u0004'))).toBe(true);
    expect(contentFitsName('plan.xlsx', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1]))).toBe(true);
    expect(contentFitsName('plan.xlsx', HTML)).toBe(false);
  });

  it('takes a WebP only with its marker, whatever its RIFF size says', () => {
    expect(contentFitsName('a.webp', Buffer.from('RIFF\u0010\u0000\u0000\u0000WEBPVP8 '))).toBe(true);
    expect(contentFitsName('a.webp', Buffer.from('RIFF\u0010\u0000\u0000\u0000AVI LIST'))).toBe(false);
    expect(contentFitsName('a.webp', Buffer.from('RIFF\u0010\u0000\u0000\u0000WAVEfmt '))).toBe(false);
  });

  it('takes anything named as text, and refuses only a page under any other name', () => {
    expect(contentFitsName('page.md', HTML)).toBe(true);
    expect(contentFitsName('data.bin', Buffer.from([1, 2, 3]))).toBe(true);
    expect(contentFitsName('data.bin', HTML)).toBe(false);
    // A byte-order mark or a comment before the page does not hide it.
    expect(contentFitsName('data.bin', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), HTML]))).toBe(false);
    expect(contentFitsName('data.bin', Buffer.from('<!-- built --> <html><script>alert(1)</script>'))).toBe(false);
    // Nor does a comment that runs past the first bytes read, with the page after it.
    expect(contentFitsName('data.bin', Buffer.from(`<!-- ${'x'.repeat(600)}`))).toBe(false);
    // A name that is no key of the table answers as any other.
    expect(contentFitsName('x.constructor', Buffer.from([1]))).toBe(true);
  });
});
