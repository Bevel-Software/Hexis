import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { branchRefFor, workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { ChangeRunner, DbChangeQueue, type ChangeQueueEntry, type ChangeQueueItem } from '../../change-queue/index.js';
import type { Database } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { DbRepositoryStore } from '../../repositories/index.js';
import { DbSpaceStore } from '../../spaces/index.js';
import { SpaceFiles, type ChangeBy, type SpaceRepository } from '../index.js';

/**
 * `SpaceFiles.change` (`7ee4d0d26`, plan D57): several changes to ONE space
 * as one change. One transaction; for a repository space one queue entry,
 * items in the order made; `onChanged` and `queued` told once, after; what
 * `make` throws undoes all of it. Over the real node stores, the real
 * `DbChangeQueue`, and at the end the real `ChangeRunner` over real git.
 */
const ANN = { name: 'Ann', email: 'ann@x.io' };
const BOB = { name: 'Bob', email: 'bob@x.io' };
const AS: ChangeBy = { author: ANN };
const BIN = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', HOME: os.tmpdir() },
  }).trim();

interface Harness {
  db: Database;
  close: () => Promise<void>;
  nodes: DbNodeStore;
  versions: DbNodeVersionStore;
  queue: DbChangeQueue;
  files: SpaceFiles;
  kept: Map<string, SpaceRepository>;
  told: Array<[string, string[]]>;
  woken: string[];
  blobs: Map<string, Buffer>;
  newRepository: () => Promise<Omit<SpaceRepository, 'folder'>>;
  newSpace: (repository?: Omit<SpaceRepository, 'folder'>, folder?: string) => Promise<string>;
  entriesOf: (workspaceId: string) => Promise<Array<ChangeQueueEntry & { items: ChangeQueueItem[] }>>;
  allEntries: () => Promise<number>;
}

const hex = (): string => randomBytes(4).toString('hex');

async function harness(name: string): Promise<Harness> {
  const { db, close } = await openMigratedScratchDb(name);
  const nodes = new DbNodeStore(db);
  const versions = new DbNodeVersionStore(db);
  const queue = new DbChangeQueue(db);
  const spaceStore = new DbSpaceStore(db, nodes);
  const repositories = new DbRepositoryStore(db);
  const kept = new Map<string, SpaceRepository>();
  const told: Array<[string, string[]]> = [];
  const woken: string[] = [];
  const blobs = new Map<string, Buffer>();
  const files = new SpaceFiles({
    nodes,
    versions,
    transact: (fn) => db.transaction((tx) => fn(tx)),
    repositoryOf: (spaceId) => kept.get(spaceId) ?? null,
    queue,
    queued: (workspaceId) => woken.push(workspaceId),
    onChanged: (spaceId, paths) => told.push([spaceId, [...paths]]),
    keepBytes: async (_at, bytes) => {
      const id = randomBytes(20).toString('hex');
      blobs.set(id, Buffer.from(bytes));
      return id;
    },
  });
  return {
    db,
    close,
    nodes,
    versions,
    queue,
    files,
    kept,
    told,
    woken,
    blobs,
    newRepository: async () => {
      const key = `repo-${hex()}`;
      const record = await repositories.create({ key, source: 'managed', defaultBranch: 'main' });
      const branch = branchRefFor(key, 'main');
      return { workspaceId: workspaceIdForBranch(branch), repositoryId: record.id, branch };
    },
    newSpace: async (repository, folder = '') => {
      const id = (
        await spaceStore.create({
          app: 'knowledge',
          name: `Space ${hex()}`,
          ...(repository ? { repositoryId: repository.repositoryId, folder } : {}),
        })
      ).id;
      if (repository) kept.set(id, { ...repository, folder });
      return id;
    },
    entriesOf: async (workspaceId) => {
      const rows = (await db.execute(sql`select id from change_queue where workspace_id = ${workspaceId} order by id`)).rows as Array<{ id: number | string }>;
      const out: Array<ChangeQueueEntry & { items: ChangeQueueItem[] }> = [];
      for (const row of rows) out.push({ ...(await queue.byId(Number(row.id)))!, items: await queue.itemsOf(Number(row.id)) });
      return out;
    },
    allEntries: async () => Number(((await db.execute(sql`select count(*)::int as n from change_queue`)).rows[0] as { n: number }).n),
  };
}

const items = (entry: { items: ChangeQueueItem[] }) => entry.items.map((i) => [i.operation, i.path, i.newPath ?? null, i.content ?? null]);

describe.skipIf(!PG_ADMIN_URL)('SpaceFiles.change: several changes to one space as one', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness('space_files_change');
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await h?.close();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('every kind of change inside is ONE entry with the message, items in the order made, no `as` needed inside; told once after', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo, 'kb');
    await h.files.write(space, 'old/gone.txt', 'g', null, AS);
    await h.files.write(space, 'src/m.txt', 'm', null, AS);
    h.told.length = 0;
    h.woken.length = 0;
    const answer = await h.files.change(space, AS, 'Many things', async () => {
      await h.files.write(space, 'a.txt', 'a', null);
      await h.files.writeMany(space, [{ path: 'b.txt', content: 'b' }, { path: 'c.txt', content: 'c' }], null);
      await h.files.writeBytes(space, 'pic.png', BIN, null);
      await h.files.remove(space, 'old/gone.txt');
      await h.files.move(space, 'src/m.txt', 'dst/m.txt', null);
      await h.files.makeFolder(space, 'empty', null);
      expect(h.told).toEqual([]);
      expect(h.woken).toEqual([]);
      return 'made';
    });
    expect(answer).toBe('made');
    const entries = await h.entriesOf(repo.workspaceId);
    expect(entries).toHaveLength(3);
    const whole = entries[2]!;
    expect(whole.message).toBe('Many things');
    expect(whole.author).toMatchObject(ANN);
    expect(whole.items.map((i) => [i.operation, i.path, i.newPath ?? null])).toEqual([
      ['write', 'kb/a.txt', null],
      ['write', 'kb/b.txt', null],
      ['write', 'kb/c.txt', null],
      ['write', 'kb/pic.png', null],
      ['delete', 'kb/old/gone.txt', null],
      ['write', 'kb/old/.gitkeep', null],
      ['move', 'kb/src/m.txt', 'kb/dst/m.txt'],
      ['write', 'kb/src/.gitkeep', null],
      ['write', 'kb/empty/.gitkeep', null],
    ]);
    expect(whole.items[3]!.blobId).toMatch(/^[0-9a-f]{40}$/);
    expect(h.told).toEqual([[space, ['a.txt', 'b.txt', 'c.txt', 'pic.png', 'old/gone.txt', 'src/m.txt', 'dst/m.txt', 'empty']]]);
    expect(h.woken).toEqual([repo.workspaceId]);
  });

  it('the changes inside are made as the group\'s author, whoever an inner call names; `as.message` is the message when given', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo);
    await h.files.change(space, { author: ANN, message: 'From as' }, 'From the call', async () => {
      await h.files.write(space, 'x.txt', 'x', null, { author: BOB, message: 'Bob says' });
    });
    const [entry] = await h.entriesOf(repo.workspaceId);
    expect(entry!.author).toMatchObject(ANN);
    expect(entry!.message).toBe('From as');
  });

  it('at, list and filesBelow read what the group has done so far; others see nothing until it ends', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo);
    await h.files.change(space, AS, 'Reads', async () => {
      await h.files.write(space, 'd/one.txt', '1', null);
      await h.files.makeFolder(space, 'd/e', null);
      expect((await h.files.at(space, 'd/one.txt'))?.content).toBe('1');
      expect((await h.files.list(space, 'd')).map((n) => n.name)).toEqual(['e', 'one.txt']);
      expect((await h.files.filesBelow(space, '')).map((n) => n.path)).toEqual(['d/one.txt']);
      // Outside the group's transaction: not there yet.
      expect(await h.nodes.byPath(space, 'd/one.txt')).toBeNull();
    });
    expect(await h.nodes.byPath(space, 'd/one.txt')).not.toBeNull();
  });

  it('what `make` throws undoes all of it: no node, no entry, nobody told, and the error comes out', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo);
    await h.files.write(space, 'keep.txt', 'before', null, AS);
    h.told.length = 0;
    h.woken.length = 0;
    await expect(
      h.files.change(space, AS, 'Undone', async () => {
        await h.files.write(space, 'keep.txt', 'after', null);
        await h.files.write(space, 'new.txt', 'n', null);
        await h.files.remove(space, 'keep.txt');
        throw new Error('changed my mind');
      }),
    ).rejects.toThrow('changed my mind');
    expect((await h.files.at(space, 'keep.txt'))?.content).toBe('before');
    expect(await h.files.at(space, 'new.txt')).toBeNull();
    expect(await h.versions.list((await h.files.at(space, 'keep.txt'))!.id)).toEqual([]);
    expect(await h.entriesOf(repo.workspaceId)).toHaveLength(1);
    expect(h.told).toEqual([]);
    expect(h.woken).toEqual([]);
  });

  it('a refusal inside (an expectation not met) undoes the changes made before it', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo);
    await h.files.write(space, 'there.txt', 't', null, AS);
    await expect(
      h.files.change(space, AS, 'Refused', async () => {
        await h.files.write(space, 'first.txt', 'f', null);
        await h.files.write(space, 'there.txt', 'x', null, undefined, { absent: true });
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await h.files.at(space, 'first.txt')).toBeNull();
    expect(await h.entriesOf(repo.workspaceId)).toHaveLength(1);
  });

  it('a group that changes nothing queues nothing and tells nobody', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo);
    await h.files.write(space, 'same.txt', 's', null, AS);
    h.told.length = 0;
    await h.files.change(space, AS, 'Nothing', async () => {
      await h.files.write(space, 'same.txt', 's', null);
      expect(await h.files.remove(space, 'absent.txt')).toBe(0);
    });
    expect(await h.entriesOf(repo.workspaceId)).toHaveLength(1);
    expect(h.told).toEqual([]);
  });

  it('a group inside a group throws, and the outer group is undone', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo);
    await expect(
      h.files.change(space, AS, 'Outer', async () => {
        await h.files.write(space, 'outer.txt', 'o', null);
        await h.files.change(space, AS, 'Inner', async () => {
          await h.files.write(space, 'inner.txt', 'i', null);
        });
      }),
    ).rejects.toThrow(/one change is not made inside another/);
    expect(await h.files.at(space, 'outer.txt')).toBeNull();
    expect(await h.files.at(space, 'inner.txt')).toBeNull();
    expect(await h.entriesOf(repo.workspaceId)).toEqual([]);
  });

  it('a call for another space inside a group throws, for every kind of call, and nothing of the other space is changed', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo, 'mine');
    const other = await h.newSpace(repo, 'other');
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['write', () => h.files.write(other, 'o.txt', 'o', null, AS)],
      ['writeMany', () => h.files.writeMany(other, [{ path: 'o.txt', content: 'o' }], null, AS)],
      ['writeBytes', () => h.files.writeBytes(other, 'o.png', BIN, null, AS)],
      ['remove', () => h.files.remove(other, 'o.txt', AS)],
      ['move', () => h.files.move(other, 'o.txt', 'p.txt', null, AS)],
      ['makeFolder', () => h.files.makeFolder(other, 'o', null, AS)],
    ];
    for (const [name, call] of calls) {
      await expect(
        h.files.change(space, AS, `Other ${name}`, async () => {
          await h.files.write(space, 'mine.txt', name, null);
          await call();
        }),
        name,
      ).rejects.toThrow(/one change is to one space/);
    }
    expect(await h.files.at(space, 'mine.txt')).toBeNull();
    expect(await h.files.at(other, 'o.txt')).toBeNull();
    expect(await h.files.at(other, 'o')).toBeNull();
    expect(await h.entriesOf(repo.workspaceId)).toEqual([]);
  });

  it('a database space: one transaction, no entry, told once; a throw undoes it', async () => {
    const space = await h.newSpace();
    const before = await h.allEntries();
    h.told.length = 0;
    await h.files.change(space, undefined, 'Db', async () => {
      await h.files.write(space, 'a.txt', 'a', null);
      await h.files.makeFolder(space, 'f', null);
      await h.files.move(space, 'a.txt', 'f/a.txt', null);
    });
    expect((await h.files.at(space, 'f/a.txt'))?.content).toBe('a');
    expect(await h.files.at(space, 'f/.gitkeep')).toBeNull();
    expect(await h.allEntries()).toBe(before);
    // Told once; a folder made in a database space makes no placeholder, and is not among the paths.
    expect(h.told).toEqual([[space, ['a.txt', 'a.txt', 'f/a.txt']]]);
    await expect(
      h.files.change(space, undefined, 'Db undone', async () => {
        await h.files.remove(space, 'f');
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect((await h.files.at(space, 'f/a.txt'))?.content).toBe('a');
  });

  it('two groups at once on two spaces each queue their own entry with only their own items', async () => {
    const repoA = await h.newRepository();
    const repoB = await h.newRepository();
    const a = await h.newSpace(repoA);
    const b = await h.newSpace(repoB);
    const group = (space: string, tag: string) =>
      h.files.change(space, { author: tag === 'A' ? ANN : BOB }, `Group ${tag}`, async () => {
        for (let i = 0; i < 5; i++) {
          await h.files.write(space, `${tag}-${i}.txt`, tag, null);
          await delay(5);
        }
      });
    await Promise.all([group(a, 'A'), group(b, 'B')]);
    const [ea] = await h.entriesOf(repoA.workspaceId);
    const [eb] = await h.entriesOf(repoB.workspaceId);
    expect(ea!.message).toBe('Group A');
    expect(ea!.author).toMatchObject(ANN);
    expect(ea!.items.map((i) => i.path)).toEqual(['A-0.txt', 'A-1.txt', 'A-2.txt', 'A-3.txt', 'A-4.txt']);
    expect(eb!.author).toMatchObject(BOB);
    expect(eb!.items.map((i) => i.path)).toEqual(['B-0.txt', 'B-1.txt', 'B-2.txt', 'B-3.txt', 'B-4.txt']);
    expect((await h.files.filesBelow(a, '')).map((n) => n.path)).toHaveLength(5);
    expect((await h.files.filesBelow(b, '')).map((n) => n.path)).toHaveLength(5);
  });

  it('a call made after its group ended (a promise that escaped `make`) is refused, and writes nothing', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo);
    let escaped: Promise<unknown> | undefined;
    await h.files.change(space, AS, 'Escaping', async () => {
      await h.files.write(space, 'in.txt', 'i', null);
      escaped = (async () => {
        await delay(100);
        return h.files.write(space, 'late.txt', 'l', null, AS);
      })();
      escaped.catch(() => {});
    });
    await expect(escaped!).rejects.toThrow(/the change this was part of is over/);
    expect(await h.files.at(space, 'late.txt')).toBeNull();
    const entries = await h.entriesOf(repo.workspaceId);
    expect(entries.map(items)).toEqual([[['write', 'in.txt', null, 'i']]]);
  });

  it('a group that writes then removes a file: the file is gone, the entry holds both in order', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo);
    await h.files.change(space, AS, 'Write then remove', async () => {
      await h.files.write(space, 'tmp/t.txt', 't', null);
      expect(await h.files.remove(space, 'tmp/t.txt')).toBe(1);
    });
    expect(await h.files.at(space, 'tmp/t.txt')).toBeNull();
    expect(await h.files.at(space, 'tmp')).toMatchObject({ kind: 'folder' });
    const [entry] = await h.entriesOf(repo.workspaceId);
    expect(items(entry!)).toEqual([
      ['write', 'tmp/t.txt', null, 't'],
      ['delete', 'tmp/t.txt', null, null],
      ['write', 'tmp/.gitkeep', null, ''],
    ]);
  });

  it('a group that moves a folder then writes into the new place', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo);
    await h.files.write(space, 'old/a.txt', 'a', null, AS);
    await h.files.change(space, AS, 'Move and write', async () => {
      await h.files.move(space, 'old', 'new', null);
      await h.files.write(space, 'new/b.txt', 'b', null);
    });
    expect((await h.files.filesBelow(space, '')).map((n) => n.path)).toEqual(['new/a.txt', 'new/b.txt']);
    expect(await h.files.at(space, 'old')).toBeNull();
    const entries = await h.entriesOf(repo.workspaceId);
    expect(items(entries[1]!)).toEqual([
      ['move', 'old', 'new', null],
      ['write', 'new/b.txt', null, 'b'],
    ]);
  });
});

describe.skipIf(!PG_ADMIN_URL)('SpaceFiles.change: the runner applies grouped entries to a real working tree', () => {
  let h: Harness;
  let root: string;
  const work = new Map<string, string>();
  let runner: ChangeRunner;

  beforeAll(async () => {
    h = await harness('space_files_change_git');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'space-files-change-'));
    runner = new ChangeRunner({
      queue: h.queue,
      checkoutDir: async (entry) => work.get(entry.workspaceId)!,
      bytes: async (_entry, blobId) => h.blobs.get(blobId)!,
      commit: async (entry, paths, put) => {
        await put(null);
        const dir = work.get(entry.workspaceId)!;
        for (const p of paths) {
          try {
            git(dir, 'add', '-A', '--', p);
          } catch (err) {
            if (!/did not match any files/.test(String((err as { stderr?: string }).stderr ?? err))) throw err;
          }
        }
        if (git(dir, 'status', '--porcelain', '--untracked-files=no') === '') return null;
        git(dir, '-c', `user.name=${entry.author.name}`, '-c', `user.email=${entry.author.email}`, 'commit', '-q', '-m', entry.message ?? 'Update');
        git(dir, 'push', '-q', 'origin', 'HEAD:main');
        return git(dir, 'rev-parse', 'HEAD');
      },
    });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await h?.close();
    await dropScratchDatabases();
    fs.rmSync(root, { recursive: true, force: true });
  }, PG_TEST_TIMEOUT);

  const checkout = (workspaceId: string): string => {
    const name = hex();
    const remote = path.join(root, `${name}.git`);
    const dir = path.join(root, name);
    git(root, 'init', '-q', '--bare', '-b', 'main', remote);
    git(root, 'clone', '-q', remote, dir);
    fs.writeFileSync(path.join(dir, 'README.md'), 'seed\n');
    git(dir, 'add', '-A');
    git(dir, '-c', 'user.name=Seed', '-c', 'user.email=seed@x.io', 'commit', '-q', '-m', 'Seed');
    git(dir, 'push', '-q', 'origin', 'HEAD:main');
    work.set(workspaceId, dir);
    return dir;
  };
  const tree = (dir: string): string[] => git(dir, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').filter(Boolean).sort();

  it('one commit per grouped entry, in order, as its author with its message; the tree ends as the nodes and clean', async () => {
    const repo = await h.newRepository();
    const space = await h.newSpace(repo, 'kb');
    const dir = checkout(repo.workspaceId);
    await h.files.change(space, AS, 'First group', async () => {
      await h.files.write(space, 'old/a.txt', 'a', null);
      await h.files.write(space, 'tmp/t.txt', 't', null);
      await h.files.remove(space, 'tmp/t.txt');
      await h.files.writeBytes(space, 'pic.png', BIN, null);
    });
    await h.files.change(space, { author: BOB }, 'Second group', async () => {
      await h.files.move(space, 'old', 'new', null);
      await h.files.write(space, 'new/b.txt', 'b', null);
      await h.files.makeFolder(space, 'empty/deep', null);
      await h.files.move(space, 'pic.png', 'img/pic.png', null);
    });
    await runner.drainAll();
    const log = git(dir, 'log', '--format=%an|%s', '-n', '3').split('\n');
    expect(log).toEqual(['Bob|Second group', 'Ann|First group', 'Seed|Seed']);
    expect(tree(dir)).toEqual(
      ['README.md', 'kb/empty/deep/.gitkeep', 'kb/img/pic.png', 'kb/new/a.txt', 'kb/new/b.txt', 'kb/tmp/.gitkeep'].sort(),
    );
    expect(fs.readFileSync(path.join(dir, 'kb/img/pic.png')).equals(Buffer.from(BIN))).toBe(true);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(dir, 'rev-parse', 'origin/main'));
    // The nodes hold the same files, the placeholders being nodes too.
    const inNodes = (await h.nodes.listUnder(space, '', { recursive: true, limit: 500 })).nodes
      .filter((n) => n.kind !== 'folder')
      .map((n) => `kb/${n.path}`)
      .sort();
    expect(inNodes).toEqual(tree(dir).filter((p) => p !== 'README.md'));
  });
});
