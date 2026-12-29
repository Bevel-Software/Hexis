import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eventually } from '../../__tests__/eventually.js';
import { MemoryObjectStore } from '../../__tests__/memory-object-store.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { startPersonalPlatform, type Answer, type PersonalPlatform } from './personal-platform.js';

// What is "too large for memory" is 2048 MB. Here it is 2,000 bytes, so the
// path such a file takes is walked with files a test can make.
vi.mock('../../modules/file-storage/file-storage.js', async (original) => ({
  ...(await original<typeof import('../../modules/file-storage/file-storage.js')>()),
  STORED_FILE_IN_MEMORY_MAX_BYTES: 2000,
}));

const run = promisify(execFile);
const KB = 'knowledge-base';

/**
 * A file too large to pass through memory, on a whole server with a file
 * storage: it is uploaded with a token, which keeps it on disk, and the apply
 * sends it from there to the bucket. The path then holds its address, as it
 * does for any stored file.
 */
describe.skipIf(!PG_ADMIN_URL)('a file too large for memory, on a whole server', () => {
  let p: PersonalPlatform;
  const BUCKET_LINKS = 'https://bucket.test/kept/';
  const bucket = new MemoryObjectStore(true, BUCKET_LINKS);

  beforeAll(async () => {
    p = await startPersonalPlatform({
      objectStore: bucket,
      env: { S3_MIN_FILE_MB: '0.001' },
      // The root access.md of an existing deployment: Admin may download.
      seeded: { 'access.md': '---\n# The access a new knowledge base starts with.\n---\nwrite:\n  - role/Admin\ndownload:\n  - role/Admin\n' },
    });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const ok = (res: Answer, status = 200): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body;
  };
  /** Bytes that are not text, larger than is read into memory here. */
  const master = () => Buffer.concat([Buffer.from([0, 255]), randomBytes(5000)]);
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  /** Send `bytes` with a new token; the token, to apply. */
  const sent = async (filename: string, bytes: Buffer): Promise<string> => {
    const issued = ok(await p.admin.tool('request_file_upload', {}));
    const res = await fetch(`${String(issued.uploadUrl)}?filename=${encodeURIComponent(filename)}`, { method: 'POST', body: new Uint8Array(bytes) });
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return String(issued.token);
  };
  const applied = (branch: string, token: string, destination: string, mode?: string) =>
    p.admin.tool('apply_file_upload', { branch, token, destination: `${KB}/${destination}`, ...(mode ? { mode } : {}) });
  /** The file's download. The access rules of a space are brought over after the server starts, so the first one may wait for them. */
  const linked = (branch: string, path: string) =>
    eventually('a download of the file', async () => {
      const answer = ok(await p.admin.tool('request_file_download', { branch, paths: [`${KB}/${path}`] }));
      return (answer.files as Array<{ bytes: number; sha256: string; downloadUrl: string }>)[0];
    });
  const inGit = async (spec: string) => (await run('git', ['-C', p.repository, 'show', spec])).stdout;
  const FOLDER = 'KnowledgeBase/Masters';
  const first = master();

  it('lands on the default branch from the disk: the bucket has the file, the path its address', async () => {
    const answer = ok(await applied('main', await sent('master.psb', first), FOLDER));
    expect(answer).toMatchObject({ count: 1, files: [{ path: `${KB}/${FOLDER}/master.psb`, outcome: 'created' }] });
    expect(bucket.keys()).toHaveLength(1);
    const key = bucket.keys()[0]!;
    expect(bucket.objects.get(key)!.at(-1)!.bytes.equals(first)).toBe(true);
    // A download is the bucket's own link, with the hash and size of the file that was sent.
    const link = await linked('main', `${FOLDER}/master.psb`);
    expect(link).toMatchObject({ bytes: first.byteLength, sha256: sha256(first) });
    expect(link.downloadUrl.startsWith(`${BUCKET_LINKS}${key}?`)).toBe(true);
    expect(ok(await p.admin.tool('file_stat', { branch: 'main', path: `${KB}/${FOLDER}/master.psb` }))).toMatchObject({ size: first.byteLength });
    await eventually('the address in git', async () => {
      const held = await inGit(`main:${FOLDER}/master.psb`).catch(() => '');
      return held === `hexis-file://${key}?sha256=${sha256(first)}&size=${first.byteLength}&version=v1\n`;
    });
  }, PG_TEST_TIMEOUT);

  it('replaces the file as a new version of the same object', async () => {
    const second = master();
    const refused = await applied('main', await sent('master.psb', second), FOLDER);
    // `create` is the default: the file is there, so nothing lands and nothing is kept.
    expect(ok(refused)).toMatchObject({ count: 0, files: [{ outcome: 'refused', error: 'exists' }] });
    expect(bucket.objects.get(bucket.keys()[0]!)).toHaveLength(1);
    expect(ok(await applied('main', await sent('master.psb', second), FOLDER, 'overwrite'))).toMatchObject({ count: 1, files: [{ outcome: 'replaced' }] });
    expect(bucket.keys()).toHaveLength(1);
    expect(bucket.objects.get(bucket.keys()[0]!)).toHaveLength(2);
    expect(await linked('main', `${FOLDER}/master.psb`)).toMatchObject({ bytes: second.byteLength, sha256: sha256(second) });
  }, PG_TEST_TIMEOUT);

  it('lands on a draft as an object of its own, and the default branch keeps its file', async () => {
    const onMain = await linked('main', `${FOLDER}/master.psb`);
    const draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/master' })).branch as { name: string }).name;
    const third = master();
    expect(ok(await applied(draft, await sent('master.psb', third), FOLDER, 'overwrite'))).toMatchObject({ count: 1 });
    expect(bucket.keys()).toHaveLength(2);
    // Under the id of the file it is a state of, so every state of the file is removed together.
    expect(bucket.keys()[1]!.split('/').slice(0, 2)).toEqual(bucket.keys()[0]!.split('/').slice(0, 2));
    const onDraft = await linked(draft, `${FOLDER}/master.psb`);
    expect(onDraft).toMatchObject({ bytes: third.byteLength, sha256: sha256(third) });
    expect(onDraft.downloadUrl.startsWith(`${BUCKET_LINKS}${bucket.keys()[1]!}?`)).toBe(true);
    expect(await linked('main', `${FOLDER}/master.psb`)).toEqual(expect.objectContaining({ sha256: onMain.sha256 }));
    // A new file on the draft lands the same way.
    const fourth = master();
    expect(ok(await applied(draft, await sent('second.psb', fourth), FOLDER))).toMatchObject({ count: 1, files: [{ outcome: 'created' }] });
    expect(await linked(draft, `${FOLDER}/second.psb`)).toMatchObject({ bytes: fourth.byteLength, sha256: sha256(fourth) });
  }, PG_TEST_TIMEOUT);

  it('lands an archive too large to open as the one file it is', async () => {
    const zip = new AdmZip();
    zip.addFile('inside.bin', randomBytes(4000));
    const archive = zip.toBuffer();
    expect(archive.byteLength).toBeGreaterThan(2000);
    const answer = ok(await applied('main', await sent('assets.zip', archive), FOLDER));
    expect(answer).toMatchObject({ count: 1, files: [{ path: `${KB}/${FOLDER}/assets.zip`, outcome: 'created' }] });
    expect(await linked('main', `${FOLDER}/assets.zip`)).toMatchObject({ bytes: archive.byteLength, sha256: sha256(archive) });
  }, PG_TEST_TIMEOUT);

  it('still takes no address written by hand, also one of a file that was kept from disk', async () => {
    const kept = await linked('main', `${FOLDER}/assets.zip`);
    const address = `hexis-file://${bucket.keys().at(-1)}?sha256=${kept.sha256}&size=${kept.bytes}&version=v1\n`;
    const main = `/workspace/${encodeURIComponent('~primary~main')}`;
    const res = await p.admin.call('PUT', `${main}/file?path=${encodeURIComponent(`${KB}/${FOLDER}/mine.bin`)}`, { content: address });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(JSON.stringify(res.body)).toContain('only Hexis writes');
  }, PG_TEST_TIMEOUT);

  it('leaves nothing in the bucket for an upload that is refused', async () => {
    const before = bucket.keys().length;
    // A folder is at the path the file would take.
    ok(await p.admin.tool('mkdir', { branch: 'main', path: `${KB}/${FOLDER}/taken.psb` }));
    const res = await applied('main', await sent('taken.psb', master()), FOLDER, 'overwrite');
    expect(JSON.stringify(res.body)).not.toContain('"outcome":"created"');
    // Also from this bucket, which keeps versions: the file had an id of its own, so it goes for good.
    expect(bucket.keys()).toHaveLength(before);
  }, PG_TEST_TIMEOUT);
});
