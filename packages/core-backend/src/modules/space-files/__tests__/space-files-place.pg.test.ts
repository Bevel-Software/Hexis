import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryObjectStore } from '../../../__tests__/memory-object-store.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { branchRefFor, workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { DbChangeQueue } from '../../change-queue/index.js';
import { FileStorage } from '../../file-storage/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { DbRepositoryStore } from '../../repositories/index.js';
import { DbSpaceStore } from '../../spaces/index.js';
import { SPACE_FILE_MAX_BYTES, SpaceFiles, type ChangeBy, type SpaceRepository } from '../index.js';

/**
 * Where `SpaceFiles.writeBytes` keeps a file, in a deployment with a file
 * storage: the name and the size say it (`placeFor`), never the bytes. In a
 * space kept in a repository and in one kept in the database.
 */
const AS: ChangeBy = { author: { name: 'Ann', email: 'ann@x.io' } };
/** Text in Latin-1, as an older export writes it: not UTF-8. */
const LATIN1 = Buffer.from('Größe;Preis\n', 'latin1');

describe.skipIf(!PG_ADMIN_URL)('SpaceFiles.writeBytes: where a file is kept', () => {
  let close: () => Promise<void>;
  let nodes: DbNodeStore;
  let files: SpaceFiles;
  let inGit: string;
  let inDatabase: string;
  const bucket = new MemoryObjectStore(true);
  const blobs: Buffer[] = [];

  beforeAll(async () => {
    const opened = await openMigratedScratchDb('space_files_place');
    const { db } = opened;
    close = opened.close;
    nodes = new DbNodeStore(db);
    const spaces = new DbSpaceStore(db, nodes);
    const key = `repo-${randomBytes(4).toString('hex')}`;
    const repository = await new DbRepositoryStore(db).create({ key, source: 'managed', defaultBranch: 'main' });
    const branch = branchRefFor(key, 'main');
    const at: SpaceRepository = { workspaceId: workspaceIdForBranch(branch), repositoryId: repository.id, branch, folder: '' };
    inGit = (await spaces.create({ app: 'knowledge', name: 'In git', repositoryId: repository.id, folder: '' })).id;
    inDatabase = (await spaces.create({ app: 'knowledge', name: 'In the database' })).id;
    files = new SpaceFiles({
      nodes,
      versions: new DbNodeVersionStore(db),
      transact: (fn) => db.transaction((tx) => fn(tx)),
      repositoryOf: (spaceId) => (spaceId === inGit ? at : null),
      queue: new DbChangeQueue(db),
      keepBytes: async (_at, bytes) => {
        blobs.push(Buffer.from(bytes));
        return randomBytes(20).toString('hex');
      },
      storage: new FileStorage(bucket),
    });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const write = (space: string, path: string, bytes: Buffer) => files.writeBytes(space, path, bytes, null, space === inGit ? AS : undefined);

  it('keeps text by its name in the space, and any other name in the bucket though its bytes are text', async () => {
    for (const space of [inGit, inDatabase]) {
      await write(space, 'film/en.srt', Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHello\n'));
      expect(await nodes.byPath(space, 'film/en.srt')).toMatchObject({ content: expect.stringContaining('Hello'), storageUrl: null });
      await write(space, 'film/notes.unknown', Buffer.from('plain words\n'));
      const stored = await nodes.byPath(space, 'film/notes.unknown');
      expect(stored).toMatchObject({ content: null, storageUrl: expect.stringContaining(`hexis-file://${space}/`) });
    }
  }, PG_TEST_TIMEOUT);

  it('keeps text that is not UTF-8 in git, and refuses it with the reason in a space kept in the database', async () => {
    const before = bucket.keys().length;
    await write(inGit, 'export.csv', LATIN1);
    expect(blobs.at(-1)!.equals(LATIN1)).toBe(true);
    await expect(write(inDatabase, 'export.csv', LATIN1)).rejects.toMatchObject({ status: 400, payload: { kind: 'space-file-not-text' } });
    expect(await nodes.byPath(inDatabase, 'export.csv')).toBeNull();
    expect(bucket.keys()).toHaveLength(before);
  }, PG_TEST_TIMEOUT);

  it('puts text the database cannot hold in the bucket, where git still keeps it', async () => {
    const large = Buffer.alloc(SPACE_FILE_MAX_BYTES + 1, 'a');
    await write(inDatabase, 'large.csv', large);
    expect(await nodes.byPath(inDatabase, 'large.csv')).toMatchObject({ content: null, sizeBytes: large.byteLength, storageUrl: expect.stringContaining('hexis-file://') });
    await write(inGit, 'large.csv', large);
    expect(await nodes.byPath(inGit, 'large.csv')).toMatchObject({ content: null, storageUrl: null, blobId: expect.any(String) });
  }, PG_TEST_TIMEOUT);

  it('refuses an address written by hand, whatever the name of the file', async () => {
    const line = Buffer.from(`hexis-file://${inGit}/a/b?size=3\n`);
    for (const path of ['mine.md', 'mine.bin']) {
      await expect(write(inGit, path, line)).rejects.toMatchObject({ payload: { kind: 'space-file-is-address' } });
    }
  }, PG_TEST_TIMEOUT);
});
