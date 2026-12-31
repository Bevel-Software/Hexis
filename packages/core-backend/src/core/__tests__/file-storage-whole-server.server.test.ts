import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eventually } from '../../__tests__/eventually.js';
import { MemoryObjectStore } from '../../__tests__/memory-object-store.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { partBytesOf, partCountOf } from '../../modules/file-storage/index.js';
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
  const BUCKET_LINKS = 'https://bucket.test/kept/';
  const bucket = new MemoryObjectStore(true, BUCKET_LINKS);
  const main = `/workspace/${encodeURIComponent('~primary~main')}`;

  beforeAll(async () => {
    // A little over 1,000 bytes.
    p = await startPersonalPlatform({
      objectStore: bucket,
      env: { S3_MIN_FILE_MB: '0.001', S3_MAX_FILE_MB: '3000' },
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
  /** Upload as the app does, to `path` in the workspace `ws` (`space`: the name of the space the workspace is, when it is not the first repository). */
  const upload = async (who: Person, ws: string, path: string, bytes: Buffer, space?: string) => {
    const branch = decodeURIComponent(ws.slice('/workspace/'.length));
    const res = await who.upload(branch, space ? `${KB}/${space}/${path}` : `${KB}/${path}`, bytes);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const fileOf = async (who: Person, ws: string, path: string, more = '') => {
    const res = await who.raw('GET', `${ws}/file/raw?${at(path)}${more}`);
    // A file in the bucket is answered with the bucket's link to it.
    if (res.status === 302) return (await bucket.follow(res.location!))!;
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
      return /^hexis-file:\/\/(?:[0-9a-f-]{36}\/){2}[0-9a-f-]{36}\?size=3002&version=v\d+\n$/.test(held);
    });
    expect((await fileOf(p.admin, main, VIDEO)).equals(first)).toBe(true);
    expect(ok(await p.admin.tool('file_stat', { branch: 'main', path: `${KB}/${VIDEO}` }))).toMatchObject({ size: 3002 });
  }, PG_TEST_TIMEOUT);

  it('leaves a small text file in git, whatever its bytes', async () => {
    const small = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]);
    await upload(p.admin, main, 'KnowledgeBase/Files/dot.txt', small);
    expect(bucket.keys()).toHaveLength(1);
    await eventually('the file in git', async () => (await inGit('main:KnowledgeBase/Files/dot.txt', 'cat-file', '-s').catch(() => '')).trim() === '8');
    expect((await fileOf(p.admin, main, 'KnowledgeBase/Files/dot.txt')).equals(small)).toBe(true);
  }, PG_TEST_TIMEOUT);

  it('keeps an upload as an object of its own, under the file’s id, and still reads the one before', async () => {
    await upload(p.admin, main, VIDEO, second);
    expect(bucket.keys()).toHaveLength(2);
    expect(bucket.keys()[1]!.split('/')[1]).toBe(bucket.keys()[0]!.split('/')[1]);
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

  it("answers a download of the file with the bucket's own link, and of a file in git with the server's", async () => {
    const small = 'KnowledgeBase/Files/dot.txt';
    const answer = ok(await p.admin.tool('request_file_download', { branch: 'main', paths: [`${KB}/${VIDEO}`, `${KB}/${small}`] }));
    expect(answer.refused).toEqual([]);
    const [video, dot] = answer.files as Array<{ path: string; bytes: number; sha256: string; downloadUrl: string }>;
    // The file in the bucket: the bucket's link to the state the default branch has, with the file's own size.
    const key = bucket.keys()[1]!;
    const latest = bucket.objects.get(key)!.at(-1)!.version;
    // Hexis computes no hash of a file it keeps in the bucket.
    expect(video).toMatchObject({ path: `${KB}/${VIDEO}`, bytes: second.byteLength });
    expect(video).not.toHaveProperty('sha256');
    expect(video!.downloadUrl.startsWith(`${BUCKET_LINKS}${key}?version=${latest}&type=`)).toBe(true);
    // Answered as a download named as the file is.
    expect(video!.downloadUrl).toContain(`&as=${encodeURIComponent('attachment; filename="video.bin"')}`);
    expect(video!.downloadUrl.endsWith('&seconds=900')).toBe(true);
    // The file in git: the server's own one-time link, which serves the file.
    expect(dot!.downloadUrl).toContain('/api/agent/downloads/');
    const fetched = await fetch(dot!.downloadUrl);
    expect(fetched.status).toBe(200);
    expect((await fetched.arrayBuffer()).byteLength).toBe(8);
    expect(answer.expiresInSeconds as number).toBeGreaterThan(800);

    // A folder's zip still packs the file itself.
    const zipped = ok(await p.admin.tool('request_file_download', { branch: 'main', paths: [`${KB}/KnowledgeBase/Files`] }));
    const [folder] = zipped.folders as Array<{ downloadUrl: string }>;
    const zip = new AdmZip(Buffer.from(await (await fetch(folder!.downloadUrl)).arrayBuffer()));
    expect(zip.getEntry('KnowledgeBase/Files/video.bin')!.getData().equals(second)).toBe(true);

    // An HTML page's frame may load images from where those links lead, and the app is told so.
    const { sources } = ok(await p.admin.call('GET', '/page-image-sources')) as { sources: string[] };
    expect(sources).toHaveLength(2);
    expect(dot!.downloadUrl.startsWith(sources[0]!)).toBe(true);
    expect(sources[1]).toBe(BUCKET_LINKS);
  }, PG_TEST_TIMEOUT);

  it("opens and downloads a file in the bucket through the bucket's own link, and reads no more of it than its first bytes", async () => {
    const NOTES = 'KnowledgeBase/Files/large.json';
    const notes = Buffer.from(JSON.stringify({ notes: 'x'.repeat(3000) }));
    await upload(p.admin, main, NOTES, notes);
    const read = vi.spyOn(bucket, 'get');
    try {
      const shown = await p.admin.raw('GET', `${main}/file/raw?${at(VIDEO)}`);
      expect(shown.status).toBe(302);
      expect(shown.location!.startsWith(BUCKET_LINKS)).toBe(true);
      expect(shown.location).toContain('&as=inline&seconds=900');
      const saved = await p.admin.raw('GET', `${main}/file/raw?${at(VIDEO)}&download=1`);
      expect(saved.status).toBe(302);
      expect(saved.location).toContain(`&as=${encodeURIComponent('attachment; filename="video.bin"')}`);

      // As the app opens a file: no text of one that is not text, and the link of one that is.
      const video = ok(await p.admin.call('GET', `${main}/file?${at(VIDEO)}`));
      expect(video).toMatchObject({ content: null, stored: { bytes: second.byteLength, text: false } });
      const opened = ok(await p.admin.call('GET', `${main}/file?${at(NOTES)}`)) as { content: null; stored: { url: string; text: boolean } };
      expect(opened).toMatchObject({ content: null, stored: { bytes: notes.byteLength, text: true } });
      expect(read.mock.calls.length).toBeGreaterThan(0);
      for (const [, , first] of read.mock.calls) expect(first).toBeLessThanOrEqual(512);
      expect((await bucket.follow(opened.stored.url))!.equals(notes)).toBe(true);
    } finally {
      read.mockRestore();
    }
    // A file in git is served by Hexis, as before.
    expect((await p.admin.raw('GET', `${main}/file/raw?${at('KnowledgeBase/Files/dot.txt')}`)).status).toBe(200);
    // The tests below count the bucket's objects.
    ok(await p.admin.tool('delete_file', { branch: 'main', path: `${KB}/${NOTES}`, permanently: true }));
  }, PG_TEST_TIMEOUT);

  it("gives a draft's save an object of its own, and the default branch keeps its file", async () => {
    const draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/video' })).branch as { name: string }).name;
    const ws = `/workspace/${encodeURIComponent(draft.startsWith('~') ? draft : `~primary~${draft}`)}`;
    draftWs = ws;
    const third = large();
    await upload(p.admin, ws, VIDEO, third);
    expect(bucket.keys()).toHaveLength(3);
    expect((await fileOf(p.admin, ws, VIDEO)).equals(third)).toBe(true);
    // A download on the draft is linked to the draft's own object.
    const onDraft = ok(await p.admin.tool('request_file_download', { branch: draft, paths: [`${KB}/${VIDEO}`] }));
    const [linked] = onDraft.files as Array<{ bytes: number; downloadUrl: string }>;
    expect(linked!.bytes).toBe(third.byteLength);
    expect(linked!.downloadUrl.startsWith(`${BUCKET_LINKS}${bucket.keys()[2]!}?`)).toBe(true);
    expect((await fileOf(p.admin, main, VIDEO)).equals(second)).toBe(true);
  }, PG_TEST_TIMEOUT);

  it('copies the file, not its address', async () => {
    const copy = 'KnowledgeBase/Files/copy.bin';
    ok(await p.admin.tool('copy_file', { branch: 'main', src: `${KB}/${VIDEO}`, dest: `${KB}/${copy}` }));
    expect(bucket.keys()).toHaveLength(4);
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
    expect(await stored('KnowledgeBase/Files/dot.txt')).toBe(false);
    const refused = await p.admin.tool('delete_file', { branch: 'main', path: `${KB}/KnowledgeBase/Files/dot.txt`, permanently: true });
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('cannot be deleted permanently');
    // Nothing was deleted.
    expect((await fileOf(p.admin, main, 'KnowledgeBase/Files/dot.txt')).byteLength).toBe(8);
  }, PG_TEST_TIMEOUT);

  it('deletes a file permanently from the app: it leaves the bucket, and no other file does', async () => {
    expect(bucket.keys()).toHaveLength(4);
    const res = await p.admin.call('DELETE', `${main}/file?${at('KnowledgeBase/Files/copy.bin')}&permanently=true`);
    expect(ok(res)).toMatchObject({ status: 'deleted', permanently: true });
    expect(bucket.keys()).toHaveLength(3);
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
    expect(names).toContain('Files/dot.txt');
    expect(names).not.toContain('Files/video.bin');
    // The default branch lists what is left, and no longer the deleted file.
    const listed = JSON.stringify(ok(await p.admin.tool('list_files', { branch: 'main', path: `${KB}/KnowledgeBase/Files` })));
    expect(listed).toContain('dot.txt');
    expect(listed).not.toContain('video.bin');
    expect((await fileOf(p.admin, main, 'KnowledgeBase/Files/dot.txt')).byteLength).toBe(8);
  }, PG_TEST_TIMEOUT);

  it('keeps a file that is not text in a personal space, whatever its size', async () => {
    const gus = await p.person('gus@example.com', 'Gus Files');
    const space = ok(await gus.call('POST', '/spaces/personal', { app: 'knowledge' })).space as { id: string; name: string; defaultBranch: string };
    const ws = `/workspace/${encodeURIComponent(space.defaultBranch)}`;
    const logo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
    await upload(gus, ws, 'logo.png', logo, space.name);
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`))).toHaveLength(1);
    expect((await fileOf(gus, ws, 'logo.png')).equals(logo)).toBe(true);
    expect(JSON.stringify(ok(await gus.call('GET', `${ws}/files`)))).toContain('logo.png');

    // No git there: the node's versions are the file's history.
    const redrawn = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 9, 9, 9]);
    await upload(gus, ws, 'logo.png', redrawn, space.name);
    // An upload is an object of its own, under the file's id; the node keeps the address of the one before.
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`))).toHaveLength(2);
    expect((await fileOf(gus, ws, 'logo.png')).equals(redrawn)).toBe(true);
    const changes = ok(await gus.call('GET', `${ws}/workflow/changes?${at('logo.png')}`)).changes as Array<{ sha: string }>;
    expect(changes).toHaveLength(2);
    expect((await fileOf(gus, ws, 'logo.png', `&ref=${changes[1]!.sha}`)).equals(logo)).toBe(true);
    expect((await fileOf(gus, ws, 'logo.png', `&ref=${changes[0]!.sha}`)).equals(redrawn)).toBe(true);

    const top = `${KB}/${space.name}`;
    // A download of it is the bucket's own link, as an image.
    const [linked] = ok(await gus.tool('request_file_download', { branch: 'main', paths: [`${top}/logo.png`] })).files as Array<{ bytes: number; downloadUrl: string }>;
    expect(linked!.bytes).toBe(redrawn.byteLength);
    expect(linked!.downloadUrl.startsWith(`${BUCKET_LINKS}${space.id}/`)).toBe(true);
    expect(linked!.downloadUrl).toContain('&type=image%2Fpng&');
    // An agent copies it there: the copy is a file of its own in the bucket, and reads as the file.
    expect(ok(await gus.tool('copy_file', { branch: 'main', src: `${top}/logo.png`, dest: `${top}/logo-copy.png` }))).toMatchObject({ copied: true });
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`))).toHaveLength(3);
    expect((await fileOf(gus, ws, 'logo-copy.png')).equals(redrawn)).toBe(true);
    // And deletes the copy for good.
    expect(ok(await gus.tool('delete_file', { branch: 'main', path: `${top}/logo-copy.png`, permanently: true }))).toMatchObject({ deleted: true, permanently: true });
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`))).toHaveLength(2);

    // Text saved over it: the file it replaced is still in the history.
    ok(await gus.call('PUT', `${ws}/file?${at('logo.png')}`, { content: 'a note now\n' }));
    const after = ok(await gus.call('GET', `${ws}/workflow/changes?${at('logo.png')}`)).changes as Array<{ sha: string }>;
    expect(after).toHaveLength(3);
    expect((await fileOf(gus, ws, 'logo.png', `&ref=${after[1]!.sha}`)).equals(redrawn)).toBe(true);

    // The person's account is erased: their personal space goes, and its files leave the bucket with it.
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`)).length).toBeGreaterThan(0);
    await upload(p.admin, main, 'KnowledgeBase/Files/survivor.bin', large());
    const others = bucket.keys().filter((key) => !key.startsWith(`${space.id}/`));
    expect(others.length).toBeGreaterThan(0);
    expect(await p.core.accountErasureService.eraseUser(gus.id)).toBe(true);
    expect(bucket.keys().filter((key) => key.startsWith(`${space.id}/`))).toEqual([]);
    expect(bucket.keys()).toEqual(others);
  }, PG_TEST_TIMEOUT);

  it('keeps a file in the same place alone, out of a .zip and copied, on the default branch and in a draft', async () => {
    const before = bucket.keys().length;
    const draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/places' })).branch as { name: string }).name;
    const srt = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
    // Text by its bytes, and no text by its name.
    const other = Buffer.from('plain words\n');
    const zip = new AdmZip();
    zip.addFile('zipped.srt', srt);
    zip.addFile('zipped.unknown', other);
    // Told by whose link its download is, which a draft's file has too.
    const inBucket = async (branch: string, path: string) =>
      (ok(await p.admin.tool('request_file_download', { branch, paths: [path] })).files as Array<{ downloadUrl: string }>)[0]!.downloadUrl.startsWith(BUCKET_LINKS);
    for (const [branch, folder] of [['main', 'KnowledgeBase/Places'], [draft, 'KnowledgeBase/DraftPlaces']] as const) {
      const place = (name: string) => `${KB}/${folder}/${name}`;
      for (const [name, bytes] of [['alone.srt', srt], ['alone.unknown', other]] as const) {
        expect((await p.admin.upload(branch, place(name), bytes)).body).toMatchObject({ count: 1 });
      }
      expect((await p.admin.upload(branch, place('all.zip'), zip.toBuffer(), 'overwrite', true)).body).toMatchObject({ count: 2, total: 2 });
      for (const kind of ['srt', 'unknown']) ok(await p.admin.tool('copy_file', { branch, src: place(`alone.${kind}`), dest: place(`copied.${kind}`) }));
      for (const [kind, bytes] of [['srt', srt], ['unknown', other]] as const) {
        for (const how of ['alone', 'zipped', 'copied']) {
          const path = place(`${how}.${kind}`);
          expect(ok(await p.admin.tool('read_file', { branch, path })).content, `${branch} ${path}`).toBe(bytes.toString('utf-8'));
          expect(await inBucket(branch, path), `${branch} ${path}`).toBe(kind === 'unknown');
        }
      }
    }
    // Nothing else was put there: not the .zip itself, nor a second object of a file.
    expect(bucket.keys()).toHaveLength(before + 6);
  }, PG_TEST_TIMEOUT);

  it('reads an earlier version from the bucket: one above the 64 MiB a git command may answer with, and none above 2,048 MB', async () => {
    const MASTER = 'KnowledgeBase/Files/master.bin';
    const MiB = 1024 * 1024;
    const master = Buffer.alloc(65 * MiB);
    randomBytes(MiB).copy(master, master.byteLength - MiB);
    await upload(p.admin, main, MASTER, master);

    // One byte more than is read through Hexis: the bucket says it holds every part, and only its first bytes are made.
    const size = 2048 * MiB + 1;
    const parts = vi.spyOn(bucket, 'listParts').mockResolvedValue(
      Array.from({ length: partCountOf(size) }, (_, i) => ({ part: i + 1, bytes: partBytesOf(size, i + 1), etag: `"e${i + 1}"` })),
    );
    const complete = vi.spyOn(bucket, 'completeUpload').mockImplementation((key) => bucket.put(key, large()));
    try {
      const { token } = ok(await p.admin.tool('request_file_upload', { branch: 'main', path: `${KB}/${MASTER}`, size, mode: 'overwrite' }));
      expect(ok(await p.admin.tool('apply_file_upload', { token }))).toMatchObject({ count: 1 });
    } finally {
      parts.mockRestore();
      complete.mockRestore();
    }
    await upload(p.admin, main, MASTER, large());

    let changes: Array<{ sha: string }> = [];
    await eventually('the three saves in the history', async () => {
      changes = ok(await p.admin.call('GET', `${main}/workflow/changes?${at(MASTER)}`)).changes as Array<{ sha: string }>;
      return changes.length === 3;
    });
    const [, over, earliest] = changes.map(({ sha }) => `${main}/file/raw?${at(MASTER)}&ref=${sha}`);
    const read = await p.admin.raw('GET', earliest!);
    expect(read.status).toBe(200);
    expect(read.bytes.equals(master)).toBe(true);
    const refused = await p.admin.raw('GET', over!);
    expect(refused.status).toBe(413);
    expect(JSON.parse(refused.bytes.toString('utf-8'))).toMatchObject({ kind: 'stored-file-too-large-to-read', error: expect.stringContaining('2,048 MB') });
  }, PG_TEST_TIMEOUT);
});
