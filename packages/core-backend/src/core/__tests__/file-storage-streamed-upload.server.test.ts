import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventually } from '../../__tests__/eventually.js';
import { MemoryObjectStore } from '../../__tests__/memory-object-store.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { MAX_UPLOAD_BYTES } from '../../modules/workspace/upload-limits.js';
import { startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

const run = promisify(execFile);
const KB = 'knowledge-base';

/**
 * A file larger than is held in memory (D15), on a whole server: it goes to
 * the bucket as it arrives, and the write that follows (its lock, its access
 * rules, its commit) is given the file's address in place of its bytes. What
 * shows only when the parts meet: that the address reaches the default
 * branch's nodes and a draft's saves as the file kept for that write, through
 * the app's upload and through an agent's, and that a refused write leaves
 * nothing in the bucket.
 */
describe.skipIf(!PG_ADMIN_URL)('a file too large to hold in memory, on a whole server', () => {
  let p: PersonalPlatform;
  const bucket = new MemoryObjectStore(true, 'https://bucket.test/kept/');
  const main = `/workspace/${encodeURIComponent('~primary~main')}`;

  beforeAll(async () => {
    p = await startPersonalPlatform({
      objectStore: bucket,
      env: { S3_MIN_FILE_MB: '0.001' },
      // An existing deployment's root access.md, as the old template seeded it: Admin may download.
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
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  /** A master: a little more than is held, not text, and no two alike. */
  const master = (): Buffer => Buffer.concat([Buffer.from('8BPS\0\x01'), randomBytes(64), Buffer.alloc(MAX_UPLOAD_BYTES, 3), randomBytes(64)]);
  const fileOf = async (who: Person, ws: string, path: string) => {
    const res = await who.raw('GET', `${ws}/file/raw?${at(path)}`);
    expect(res.status, res.bytes.toString('utf-8').slice(0, 300)).toBe(200);
    return res.bytes;
  };
  const inGit = async (spec: string) => (await run('git', ['-C', p.repository, 'show', spec])).stdout;
  /** The address of a file of `bytes`, as git holds it. */
  const addressOf = (bytes: Buffer) =>
    new RegExp(`^hexis-file://(?:[0-9a-f-]{36}/){2}[0-9a-f-]{36}\\?sha256=${sha(bytes)}&size=${bytes.byteLength}&version=v\\d+\\n$`);
  /** The agent's way in: a token, the bytes to its address, the apply. */
  const agentUpload = async (who: Person, branch: string, folder: string, name: string, bytes: Buffer, mode?: string) => {
    const issued = ok(await who.tool('request_file_upload', {})) as { uploadUrl: string; token: string };
    const sent = await fetch(`${issued.uploadUrl}?filename=${encodeURIComponent(name)}`, { method: 'POST', body: new Uint8Array(bytes) });
    expect(sent.status, await sent.clone().text()).toBe(200);
    return who.tool('apply_file_upload', { branch, token: issued.token, destination: `${KB}/${folder}`, ...(mode ? { mode } : {}) });
  };
  const MASTER = 'KnowledgeBase/Masters/campaign.psd';
  const first = master();

  it('goes to the bucket as it arrives when a person uploads it, and git is given its address', async () => {
    const res = await p.admin.raw('POST', `${main}/upload?${at(MASTER)}`, first);
    expect(res.status, res.bytes.toString('utf-8')).toBe(200);
    expect(bucket.keys()).toHaveLength(1);
    expect(bucket.keys()[0]).toMatch(/^(?:[0-9a-f-]{36}\/){2}[0-9a-f-]{36}$/);
    // Handed over a piece at a time, never whole.
    expect(bucket.mostHeld).toBeGreaterThan(0);
    expect(bucket.mostHeld).toBeLessThan(1024 * 1024);
    // Read at once, before git has the change, and as the file it is.
    expect(sha(await fileOf(p.admin, main, MASTER))).toBe(sha(first));
    expect(ok(await p.admin.tool('file_stat', { branch: 'main', path: `${KB}/${MASTER}` }))).toMatchObject({ size: first.byteLength });
    await eventually('the address in git', async () => addressOf(first).test(await inGit(`main:${MASTER}`).catch(() => '')));
    // A download is the bucket's own link to it, with the file's size and hash.
    const [linked] = ok(await p.admin.tool('request_file_download', { branch: 'main', paths: [`${KB}/${MASTER}`] })).files as Array<Record<string, unknown>>;
    expect(linked).toMatchObject({ bytes: first.byteLength, sha256: sha(first) });
    expect(String(linked!.downloadUrl).startsWith(`https://bucket.test/kept/${bucket.keys()[0]!}?`)).toBe(true);
  }, PG_TEST_TIMEOUT);

  it('replaces the file with an object of its own under the same file, and the one before is still in the history', async () => {
    const second = master();
    const res = await p.admin.raw('POST', `${main}/upload?${at(MASTER)}`, second);
    expect(res.status, res.bytes.toString('utf-8')).toBe(200);
    expect(bucket.keys()).toHaveLength(2);
    // The space and the file are the same, the state is new.
    expect(bucket.keys()[1]!.split('/').slice(0, 2)).toEqual(bucket.keys()[0]!.split('/').slice(0, 2));
    expect(sha(await fileOf(p.admin, main, MASTER))).toBe(sha(second));
    let changes: Array<{ sha: string }> = [];
    await eventually('both saves in the history', async () => {
      changes = ok(await p.admin.call('GET', `${main}/workflow/changes?${at(MASTER)}`)).changes as Array<{ sha: string }>;
      return changes.length === 2;
    });
    const before = await p.admin.raw('GET', `${main}/file/raw?${at(MASTER)}&ref=${changes[1]!.sha}`);
    expect(sha(before.bytes)).toBe(sha(first));
  }, PG_TEST_TIMEOUT);

  it('is kept the same way in a draft, as an object of the draft’s own', async () => {
    const draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/masters' })).branch as { name: string }).name;
    const ws = `/workspace/${encodeURIComponent(draft.startsWith('~') ? draft : `~primary~${draft}`)}`;
    const third = master();
    const before = bucket.keys().length;
    const res = await p.admin.raw('POST', `${ws}/upload?${at(MASTER)}`, third);
    expect(res.status, res.bytes.toString('utf-8')).toBe(200);
    expect(bucket.keys()).toHaveLength(before + 1);
    expect(sha(await fileOf(p.admin, ws, MASTER))).toBe(sha(third));
    // The default branch keeps its own.
    expect(sha(await fileOf(p.admin, main, MASTER))).not.toBe(sha(third));
    const [linked] = ok(await p.admin.tool('request_file_download', { branch: draft, paths: [`${KB}/${MASTER}`] })).files as Array<Record<string, unknown>>;
    expect(linked).toMatchObject({ bytes: third.byteLength, sha256: sha(third) });

    // And through an agent's upload to the same draft.
    const fourth = master();
    const applied = ok(await agentUpload(p.admin, draft, 'KnowledgeBase/Masters', 'spring.psd', fourth));
    expect(applied).toMatchObject({ count: 1, files: [{ path: `${KB}/KnowledgeBase/Masters/spring.psd`, outcome: 'created' }] });
    expect(bucket.keys()).toHaveLength(before + 2);
    expect(sha(await fileOf(p.admin, ws, 'KnowledgeBase/Masters/spring.psd'))).toBe(sha(fourth));
  }, PG_TEST_TIMEOUT);

  it('goes to the bucket from where it arrived when an agent uploads it, and lands as one commit', async () => {
    const bytes = master();
    const before = bucket.keys().length;
    const applied = ok(await agentUpload(p.admin, 'main', 'KnowledgeBase/Masters', 'autumn.psd', bytes));
    expect(applied).toMatchObject({ count: 1, total: 1, files: [{ path: `${KB}/KnowledgeBase/Masters/autumn.psd`, outcome: 'created' }] });
    expect(bucket.keys()).toHaveLength(before + 1);
    expect(bucket.mostHeld).toBeLessThan(1024 * 1024);
    expect(sha(await fileOf(p.admin, main, 'KnowledgeBase/Masters/autumn.psd'))).toBe(sha(bytes));
    await eventually('the address in git', async () => addressOf(bytes).test(await inGit('main:KnowledgeBase/Masters/autumn.psd').catch(() => '')));
  }, PG_TEST_TIMEOUT);

  it('leaves nothing in the bucket when its write is refused', async () => {
    const before = bucket.keys();
    // An agent's upload over a file that is there, under `create`: refused before a byte goes to the bucket.
    const exists = ok(await agentUpload(p.admin, 'main', 'KnowledgeBase/Masters', 'autumn.psd', master()));
    expect(exists).toMatchObject({ count: 0, files: [{ outcome: 'refused', error: 'exists' }] });
    expect(bucket.keys()).toEqual(before);

    // Someone who may not write the default branch: told so before the file is read, in the app and as an agent.
    const reader = await p.person('reader@example.com', 'Rea Der');
    const refused = await reader.raw('POST', `${main}/upload?${at('KnowledgeBase/Masters/theirs.psd')}`, master()).catch((err: unknown) => err);
    // The connection is closed with the refusal, so the sender either reads it or finds the connection gone.
    if (!(refused instanceof Error)) expect((refused as { status: number }).status).toBeGreaterThanOrEqual(400);
    const asAgent = await agentUpload(reader, 'main', 'KnowledgeBase/Masters', 'theirs.psd', master());
    expect(asAgent.status === 200 ? (asAgent.body.count as number) : 0).toBe(0);
    expect(bucket.keys()).toEqual(before);
    const listed = JSON.stringify(ok(await p.admin.tool('list_files', { branch: 'main', path: `${KB}/KnowledgeBase/Masters` })));
    expect(listed).not.toContain('theirs.psd');
  }, PG_TEST_TIMEOUT);

  it('is kept the same way in a personal space, which has no git', async () => {
    const gus = await p.person('gus@example.com', 'Gus Files');
    const space = ok(await gus.call('POST', '/spaces/personal', { app: 'knowledge' })).space as { id: string; defaultBranch: string };
    const ws = `/workspace/${encodeURIComponent(space.defaultBranch)}`;
    const bytes = master();
    const res = await gus.raw('POST', `${ws}/upload?path=${encodeURIComponent(`${KB}/film.mov`)}`, bytes);
    expect(res.status, res.bytes.toString('utf-8')).toBe(200);
    const own = bucket.keys().filter((key) => key.startsWith(`${space.id}/`));
    expect(own).toHaveLength(1);
    expect(sha(bucket.objects.get(own[0]!)!.at(-1)!.bytes)).toBe(sha(bytes));
    const read = await gus.raw('GET', `${ws}/file/raw?path=${encodeURIComponent(`${KB}/film.mov`)}`);
    expect(read.status).toBe(200);
    expect(sha(read.bytes)).toBe(sha(bytes));
  }, PG_TEST_TIMEOUT);

  it('still takes no address written by hand, in a draft or on the default branch', async () => {
    const address = `hexis-file://${bucket.keys()[0]}?sha256=${'a'.repeat(64)}&size=3002\n`;
    const res = await p.admin.call('PUT', `${main}/file?${at('KnowledgeBase/Masters/mine.psd')}`, { content: address });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(JSON.stringify(res.body)).toContain('only Hexis writes');
    // Sent as a small upload of its own, it is a file like any other small file and never the master it names.
    const small = await p.admin.raw('POST', `${main}/upload?${at('KnowledgeBase/Masters/mine.psd')}`, Buffer.from(address));
    expect(small.status).toBe(400);
  }, PG_TEST_TIMEOUT);
});
