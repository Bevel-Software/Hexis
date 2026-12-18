import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { branchRefFor, workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { DbChangeQueue, type ChangeQueueItem } from '../../change-queue/index.js';
import type { Database } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { DbRepositoryStore } from '../../repositories/index.js';
import { DbSpaceStore } from '../../spaces/index.js';
import { SpaceFiles, type ChangeBy, type SpaceRepository } from '../index.js';

/**
 * What a text written to a space records as its base (`baseBlobId`,
 * b21ca365b): the git content id of what the node held before, as
 * `git hash-object` names it. Over the real node stores and `DbChangeQueue`;
 * a file that is not text goes into the objects of a real git repository.
 */
const AS: ChangeBy = { author: { name: 'Ann', email: 'ann@x.io' } };

describe.skipIf(!PG_ADMIN_URL)('SpaceFiles: the base a written text records', () => {
  let db: Database;
  let close: () => Promise<void>;
  let nodes: DbNodeStore;
  let queue: DbChangeQueue;
  let spaceStore: DbSpaceStore;
  let repositories: DbRepositoryStore;
  let files: SpaceFiles;
  let objects: string;
  const kept = new Map<string, SpaceRepository>();

  /** `git hash-object` of the bytes, written into the objects when `write`. */
  const hashObject = (bytes: string | Buffer, write = false): string =>
    execFileSync('git', ['hash-object', ...(write ? ['-w'] : []), '--stdin'], { cwd: objects, input: bytes, encoding: 'utf-8' }).trim();

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('space_files_base_blob'));
    nodes = new DbNodeStore(db);
    queue = new DbChangeQueue(db);
    spaceStore = new DbSpaceStore(db, nodes);
    repositories = new DbRepositoryStore(db);
    objects = fs.mkdtempSync(path.join(os.tmpdir(), 'space-files-base-'));
    execFileSync('git', ['init', '-q', objects]);
    files = new SpaceFiles({
      nodes,
      versions: new DbNodeVersionStore(db),
      transact: (fn) => db.transaction((tx) => fn(tx)),
      repositoryOf: (spaceId) => kept.get(spaceId) ?? null,
      queue,
      queued: () => {},
      keepBytes: async (_at, bytes) => hashObject(bytes, true),
    });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
    fs.rmSync(objects, { recursive: true, force: true });
  }, PG_TEST_TIMEOUT);

  const hex = (): string => randomBytes(4).toString('hex');
  const newSpace = async (inRepository: boolean): Promise<{ space: string; workspaceId: string }> => {
    const key = `repo-${hex()}`;
    const record = inRepository ? await repositories.create({ key, source: 'managed', defaultBranch: 'main' }) : null;
    const branch = branchRefFor(key, 'main');
    const space = (
      await spaceStore.create({ app: 'knowledge', name: `Space ${hex()}`, ...(record ? { repositoryId: record.id, folder: '' } : {}) })
    ).id;
    const workspaceId = record ? workspaceIdForBranch(branch) : `space:${space}`;
    if (record) kept.set(space, { workspaceId, repositoryId: record.id, branch, folder: '' });
    return { space, workspaceId };
  };
  /** Every item queued for the workspace, oldest first. */
  const itemsOf = async (workspaceId: string): Promise<ChangeQueueItem[]> => {
    const rows = (await db.execute(sql`select id from change_queue where workspace_id = ${workspaceId} order by id`)).rows as Array<{ id: number | string }>;
    const out: ChangeQueueItem[] = [];
    for (const row of rows) out.push(...(await queue.itemsOf(Number(row.id))));
    return out;
  };

  it('a new file records a null base', async () => {
    const { space, workspaceId } = await newSpace(true);
    await files.write(space, 'notes/a.txt', 'first\n', null, AS);
    const [item] = await itemsOf(workspaceId);
    expect(item).toMatchObject({ operation: 'write', path: 'notes/a.txt', content: 'first\n' });
    expect(item!.baseBlobId).toBeNull();
  }, PG_TEST_TIMEOUT);

  it('an update records the id of the earlier text, as `git hash-object` gives it', async () => {
    const { space, workspaceId } = await newSpace(true);
    await files.write(space, 'a.txt', 'first\n', null, AS);
    await files.write(space, 'a.txt', 'second\n', null, AS);
    const [, second] = await itemsOf(workspaceId);
    expect(second).toMatchObject({ content: 'second\n' });
    expect(second!.baseBlobId).toBe(hashObject('first\n'));
  }, PG_TEST_TIMEOUT);

  it('a Markdown page records the id of the text the node held, with the id it was given', async () => {
    const { space, workspaceId } = await newSpace(true);
    await files.write(space, 'p.md', '# P\n\nbody\n', null, AS);
    const held = (await nodes.byPath(space, 'p.md'))!.content!;
    await files.writeMany(space, [{ path: 'p.md', content: `${held}more\n` }], null, AS);
    const [first, second] = await itemsOf(workspaceId);
    expect(first!.content).toBe(held);
    expect(second!.baseBlobId).toBe(hashObject(held));
  }, PG_TEST_TIMEOUT);

  it('a text written over a node that held a file that is not text records that blob id', async () => {
    const { space, workspaceId } = await newSpace(true);
    const bin = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
    await files.writeBytes(space, 'pic.bin', new Uint8Array(bin), null, AS);
    await files.write(space, 'pic.bin', 'now text\n', null, AS);
    const [first, second] = await itemsOf(workspaceId);
    expect(first).toMatchObject({ operation: 'write', blobId: hashObject(bin) });
    expect(second).toMatchObject({ operation: 'write', content: 'now text\n' });
    expect(second!.baseBlobId).toBe(hashObject(bin));
  }, PG_TEST_TIMEOUT);

  it('a space kept in the database records no base: nothing is queued for it', async () => {
    const count = async (): Promise<number> => Number(((await db.execute(sql`select count(*)::int as n from change_queue`)).rows[0] as { n: number }).n);
    const before = await count();
    const { space, workspaceId } = await newSpace(false);
    await files.write(space, 'a.txt', 'first\n', null, AS);
    await files.write(space, 'a.txt', 'second\n', null, AS);
    expect((await nodes.byPath(space, 'a.txt'))!.content).toBe('second\n');
    expect(await itemsOf(workspaceId)).toEqual([]);
    expect(await count()).toBe(before);
  }, PG_TEST_TIMEOUT);
});
