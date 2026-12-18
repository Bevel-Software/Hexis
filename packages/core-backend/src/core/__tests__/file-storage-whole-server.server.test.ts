import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventually } from '../../__tests__/eventually.js';
import { MemoryObjectStore } from '../../__tests__/memory-object-store.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

const run = promisify(execFile);
const KB = 'knowledge-base';

/**
 * A deployment with a file storage (D15, D23), on a whole server with a
 * bucket that keeps versions: a large file that is not text goes to the
 * bucket, git and the node keep its address, and whoever reads the file
 * through Hexis is given the file.
 */
describe.skipIf(!PG_ADMIN_URL)('the file storage, on a whole server', () => {
  let p: PersonalPlatform;
  const bucket = new MemoryObjectStore(true);
  const main = `/workspace/${encodeURIComponent('~primary~main')}`;

  beforeAll(async () => {
    // A little over 1,000 bytes.
    p = await startPersonalPlatform({
      objectStore: bucket,
      env: { S3_MIN_FILE_MB: '0.001' },
      // An existing deployment's root access.md, as the old template seeded it: Admin may download (the zip route).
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
  const at = (path: string) => `path=${encodeURIComponent(`${KB}/${path}`)}`;
  /** Bytes that are not text, of a size the file storage takes. */
  const large = () => Buffer.concat([Buffer.from([0, 255]), randomBytes(3000)]);
  const upload = async (who: Person, ws: string, path: string, bytes: Buffer) => {
    const res = await who.raw('POST', `${ws}/upload?${at(path)}`, bytes);
    expect(res.status, res.bytes.toString('utf-8')).toBe(200);
  };
  const fileOf = async (who: Person, ws: string, path: string, more = '') => {
    const res = await who.raw('GET', `${ws}/file/raw?${at(path)}${more}`);
    expect(res.status, res.bytes.toString('utf-8').slice(0, 300)).toBe(200);
    return res.bytes;
  };
  const inGit = async (spec: string, ...args: string[]) => (await run('git', ['-C', p.repository, ...args, spec])).stdout;
  const VIDEO = 'KnowledgeBase/Files/video.bin';
  const first = large();
  const second = large();
  /** The draft that saved a state of its own of the video. */
  let draftWs = '';

  it('puts a large file that is not text in the bucket, and gives git its address', async () => {
    await upload(p.admin, main, VIDEO, first);
    expect(bucket.keys()).toHaveLength(1);
    // The space, the file, and this state of it.
    expect(bucket.keys()[0]).toMatch(/^(?:[0-9a-f-]{36}\/){2}[0-9a-f-]{36}$/);
    // Read at once, before git has the change.
    expect((await fileOf(p.admin, main, VIDEO)).equals(first)).toBe(true);
    await eventually('the address in git', async () => {
      const held = await inGit(`main:${VIDEO}`, 'show').catch(() => '');
      return /^hexis-file:\/\/(?:[0-9a-f-]{36}\/){2}[0-9a-f-]{36}\?sha256=[0-9a-f]{64}&size=3002&version=v1\n$/.test(held);
    });
    expect((await fileOf(p.admin, main, VIDEO)).equals(first)).toBe(true);
    expect(ok(await p.admin.tool('file_stat', { branch: 'main', path: `${KB}/${VIDEO}` }))).toMatchObject({ size: 3002 });
  }, PG_TEST_TIMEOUT);

  it('leaves a small one in git', async () => {
    const small = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]);
    await upload(p.admin, main, 'KnowledgeBase/Files/dot.bin', small);
    expect(bucket.keys()).toHaveLength(1);
    await eventually('the file in git', async () => (await inGit('main:KnowledgeBase/Files/dot.bin', 'cat-file', '-s').catch(() => '')).trim() === '8');
    expect((await fileOf(p.admin, main, 'KnowledgeBase/Files/dot.bin')).equals(small)).toBe(true);
  }, PG_TEST_TIMEOUT);

  it('keeps a new save as a new version of the same object, and still reads the one before', async () => {
    await upload(p.admin, main, VIDEO, second);
    expect(bucket.keys()).toHaveLength(1);
    expect(bucket.objects.get(bucket.keys()[0]!)).toHaveLength(2);
    expect((await fileOf(p.admin, main, VIDEO)).equals(second)).toBe(true);
    let changes: Array<{ sha: string }> = [];
    await eventually('both saves in the history', async () => {
      changes = ok(await p.admin.call('GET', `${main}/workflow/changes?${at(VIDEO)}`)).changes as Array<{ sha: string }>;
      return changes.length === 2;
    });
    expect((await fileOf(p.admin, main, VIDEO, `&ref=${changes[1]!.sha}`)).equals(first)).toBe(true);
    expect((await fileOf(p.admin, main, VIDEO, `&ref=${changes[0]!.sha}`)).equals(second)).toBe(true);
    expect((await fileOf(p.admin, main, VIDEO, `&ref=${changes[0]!.sha}&side=before`)).equals(first)).toBe(true);
  }, PG_TEST_TIMEOUT);

  it("gives a draft's save an object of its own, and the default branch keeps its file", async () => {
    const draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/video' })).branch as { name: string }).name;
    const ws = `/workspace/${encodeURIComponent(draft.startsWith('~') ? draft : `~primary~${draft}`)}`;
    draftWs = ws;
    const third = large();
    await upload(p.admin, ws, VIDEO, third);
    expect(bucket.keys()).toHaveLength(2);
    expect((await fileOf(p.admin, ws, VIDEO)).equals(third)).toBe(true);
    expect((await fileOf(p.admin, main, VIDEO)).equals(second)).toBe(true);
  }, PG_TEST_TIMEOUT);

  it('copies the file, not its address', async () => {
    const copy = 'KnowledgeBase/Files/copy.bin';
    ok(await p.admin.tool('copy_file', { branch: 'main', src: `${KB}/${VIDEO}`, dest: `${KB}/${copy}` }));
    expect(bucket.keys()).toHaveLength(3);
    expect((await fileOf(p.admin, main, copy)).equals(second)).toBe(true);
  }, PG_TEST_TIMEOUT);

  it('takes no address written by hand', async () => {
    const address = `hexis-file://${bucket.keys()[0]}?sha256=${'a'.repeat(64)}&size=3002\n`;
    const res = await p.admin.call('PUT', `${main}/file?${at('KnowledgeBase/Files/mine.bin')}`, { content: address });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(JSON.stringify(res.body)).toContain('only Hexis writes');
  }, PG_TEST_TIMEOUT);

  it('says which files can be deleted permanently, and refuses that for one that is not in the bucket', async () => {
    const stored = async (path: string) => ok(await p.admin.call('GET', `${main}/file/in-object-storage?${at(path)}`)).inObjectStorage;
    expect(await stored('KnowledgeBase/Files/copy.bin')).toBe(true);
    expect(await stored('KnowledgeBase/Files/dot.bin')).toBe(false);
    const refused = await p.admin.tool('delete_file', { branch: 'main', path: `${KB}/KnowledgeBase/Files/dot.bin`, permanently: true });
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('cannot be deleted permanently');
    // Nothing was deleted.
    expect((await fileOf(p.admin, main, 'KnowledgeBase/Files/dot.bin')).byteLength).toBe(8);
  }, PG_TEST_TIMEOUT);

  it('deletes a file permanently from the app: it leaves the bucket, and no other file does', async () => {
    expect(bucket.keys()).toHaveLength(3);
    const res = await p.admin.call('DELETE', `${main}/file?${at('KnowledgeBase/Files/copy.bin')}&permanently=true`);
    expect(ok(res)).toMatchObject({ status: 'deleted', permanently: true });
    expect(bucket.keys()).toHaveLength(2);
    expect((await fileOf(p.admin, main, VIDEO)).equals(second)).toBe(true);
  }, PG_TEST_TIMEOUT);

  it('deletes a file permanently for an agent: every version and the draft’s state go, and a read of one says the file is gone', async () => {
    const changes = ok(await p.admin.call('GET', `${main}/workflow/changes?${at(VIDEO)}`)).changes as Array<{ sha: string }>;
    expect(ok(await p.admin.tool('delete_file', { branch: 'main', path: `${KB}/${VIDEO}`, permanently: true }))).toMatchObject({ permanently: true });
    expect(bucket.keys()).toHaveLength(0);

    // The draft still names the file, and so does the history: each read says what happened, and nothing else breaks.
    for (const gone of [`${draftWs}/file/raw?${at(VIDEO)}`, `${main}/file/raw?${at(VIDEO)}&ref=${changes[0]!.sha}`]) {
      const read = await p.admin.raw('GET', gone);
      expect(read.status, gone).toBe(410);
      expect(read.bytes.toString('utf-8')).toContain('no longer available');
    }
    expect(JSON.stringify(ok(await p.admin.call('GET', `${draftWs}/files`)))).toContain('video.bin');
    // A zip of the draft's folder holds the files that can still be had, and leaves out the one that is gone.
    const zipped = await p.admin.raw('GET', `${draftWs}/folder/zip?download=1&${at('KnowledgeBase/Files')}`);
    expect(zipped.status, zipped.bytes.toString('utf-8').slice(0, 300)).toBe(200);
    const names = new AdmZip(zipped.bytes).getEntries().map((entry) => entry.entryName);
    expect(names).toContain('Files/dot.bin');
    expect(names).not.toContain('Files/video.bin');
    // The default branch lists what is left, and no longer the deleted file.
    const listed = JSON.stringify(ok(await p.admin.tool('list_files', { branch: 'main', path: `${KB}/KnowledgeBase/Files` })));
    expect(listed).toContain('dot.bin');
    expect(listed).not.toContain('video.bin');
    expect((await fileOf(p.admin, main, 'KnowledgeBase/Files/dot.bin')).byteLength).toBe(8);
  }, PG_TEST_TIMEOUT);

  it('keeps a file that is not text in a personal space, whatever its size', async () => {
    const gus = await p.person('gus@example.com', 'Gus Files');
    const space = ok(await gus.call('POST', '/spaces/personal', { app: 'knowledge' })).space as { id: string; name: string; defaultBranch: string };
    const ws = `/workspace/${encodeURIComponent(space.defaultBranch)}`;
    const logo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
    await upload(gus, ws, 'logo.png', logo);
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`))).toHaveLength(1);
    expect((await fileOf(gus, ws, 'logo.png')).equals(logo)).toBe(true);
    expect(JSON.stringify(ok(await gus.call('GET', `${ws}/files`)))).toContain('logo.png');

    // No git there: the bucket's versions are the file's history.
    const redrawn = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 9, 9, 9]);
    await upload(gus, ws, 'logo.png', redrawn);
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`))).toHaveLength(1);
    expect((await fileOf(gus, ws, 'logo.png')).equals(redrawn)).toBe(true);
    const changes = ok(await gus.call('GET', `${ws}/workflow/changes?${at('logo.png')}`)).changes as Array<{ sha: string }>;
    expect(changes).toHaveLength(2);
    expect((await fileOf(gus, ws, 'logo.png', `&ref=${changes[1]!.sha}`)).equals(logo)).toBe(true);
    expect((await fileOf(gus, ws, 'logo.png', `&ref=${changes[0]!.sha}`)).equals(redrawn)).toBe(true);

    // An agent copies it there: the copy is a file of its own in the bucket, and reads as the file.
    const top = `${KB}/${space.name}`;
    expect(ok(await gus.tool('copy_file', { branch: 'main', src: `${top}/logo.png`, dest: `${top}/logo-copy.png` }))).toMatchObject({ copied: true });
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`))).toHaveLength(2);
    expect((await fileOf(gus, ws, 'logo-copy.png')).equals(redrawn)).toBe(true);
    // And deletes the copy for good.
    expect(ok(await gus.tool('delete_file', { branch: 'main', path: `${top}/logo-copy.png`, permanently: true }))).toMatchObject({ deleted: true, permanently: true });
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`))).toHaveLength(1);

    // Text saved over it: the file it replaced is still in the history.
    ok(await gus.call('PUT', `${ws}/file?${at('logo.png')}`, { content: 'a note now\n' }));
    const after = ok(await gus.call('GET', `${ws}/workflow/changes?${at('logo.png')}`)).changes as Array<{ sha: string }>;
    expect(after).toHaveLength(3);
    expect((await fileOf(gus, ws, 'logo.png', `&ref=${after[1]!.sha}`)).equals(redrawn)).toBe(true);
  }, PG_TEST_TIMEOUT);
});
