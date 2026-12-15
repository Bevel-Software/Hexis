import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { users, type Database } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore, NodeRetention } from '../../nodes/index.js';
import { DbSpaceStore } from '../../spaces/index.js';
import { SpaceFiles } from '../index.js';
import { createSpaceFilesRoutes, type SpaceFilesSpace } from '../space-files.routes.js';

/**
 * A removed file of a personal space brought back (56e89d2e6): through the
 * routes, mounted as the server mounts them, and through `SpaceFiles`, over
 * the real node stores. Runs where `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('bringing back a removed file of a personal space', () => {
  let db: Database;
  let close: () => Promise<void>;
  let nodes: DbNodeStore;
  let versions: DbNodeVersionStore;
  let files: SpaceFiles;
  let spaceStore: DbSpaceStore;
  let server: http.Server;
  let base: string;
  const spaces: SpaceFilesSpace[] = [];

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('bring_back'));
    nodes = new DbNodeStore(db);
    versions = new DbNodeVersionStore(db);
    spaceStore = new DbSpaceStore(db, nodes);
    files = new SpaceFiles({ nodes, versions, transact: (fn) => db.transaction((tx) => fn(tx)) });
    const app = express();
    app.use(express.json());
    // The caller, as the auth middleware would set it.
    app.use((req, _res, next) => {
      const who = req.header('x-user');
      if (who) (req as unknown as { userId: string }).userId = who;
      if (req.header('x-admin')) (req as unknown as { user: unknown }).user = { id: who, role: 'Admin', isAdmin: true };
      next();
    });
    app.use('/api/spaces', createSpaceFilesRoutes({ files, versions, spaces: () => spaces }));
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/spaces`;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const account = async (label: string): Promise<string> => {
    const email = `${label}-${randomBytes(3).toString('hex')}@example.com`;
    const [row] = await db.insert(users).values({ email, emailBidx: email, name: label }).returning();
    return row!.id;
  };
  /** A personal space of `owner`, as the directory lists it. */
  const personal = async (owner: string): Promise<string> => {
    const record = await spaceStore.create({ app: 'knowledge', name: `Mine ${randomBytes(4).toString('hex')}`, kind: 'personal', ownerUserId: owner });
    spaces.push({ id: record.id, kind: 'personal', ownerUserId: owner, repositoryKey: null } as SpaceFilesSpace);
    return record.id;
  };
  const call = async (method: string, path: string, user: string | null, extra: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { ...(user ? { 'x-user': user } : {}), ...extra } });
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  };
  type Listed = { id: string; path: string; name: string; removedAt: string };
  const listed = async (space: string, user: string): Promise<Listed[]> => {
    const res = await call('GET', `/${space}/removed`, user);
    expect(res.status).toBe(200);
    return res.body!.removed as Listed[];
  };
  const restore = (space: string, nodeId: string, user: string, extra: Record<string, string> = {}) =>
    call('POST', `/${space}/removed/${nodeId}/restore`, user, extra);

  it('brings a removed file back with its text, its versions and its id, and it leaves the list', async () => {
    const ada = await account('ada');
    const space = await personal(ada);
    await files.write(space, 'notes/plan.md', '# Plan\n\nv1\n', ada);
    await files.write(space, 'notes/plan.md', (await files.at(space, 'notes/plan.md'))!.content!.replace('v1', 'v2'), ada);
    const before = (await files.at(space, 'notes/plan.md'))!;
    const history = await versions.list(before.id);
    expect(history.length).toBeGreaterThan(0);

    await files.remove(space, 'notes/plan.md');
    expect(await files.at(space, 'notes/plan.md')).toBeNull();
    const gone = await listed(space, ada);
    expect(gone).toEqual([expect.objectContaining({ id: before.id, path: 'notes/plan.md', name: 'plan.md' })]);
    expect(typeof gone[0]!.removedAt).toBe('string');

    expect(await restore(space, before.id, ada)).toEqual({ status: 200, body: { path: 'notes/plan.md' } });
    const after = (await files.at(space, 'notes/plan.md'))!;
    expect(after.id).toBe(before.id);
    expect(after.content).toBe(before.content);
    expect(after.content).toMatch(/^---\nid: /);
    // The earlier versions are all there, with the removal kept as one more.
    const now = await versions.list(after.id);
    expect(now).toEqual(expect.arrayContaining(history));
    expect(now.filter((v) => !history.some((h) => h.version === v.version))).toEqual([expect.objectContaining({ deleted: true })]);
    expect(await listed(space, ada)).toEqual([]);
    // Restoring it again: no such removed file.
    expect((await restore(space, before.id, ada)).status).toBe(404);
  });

  it('brings a file back into a folder that was removed with it; a folder removal lists each file, folders not', async () => {
    const ada = await account('ada');
    const space = await personal(ada);
    await files.write(space, 'proj/a.md', 'A\n', ada);
    await files.write(space, 'proj/sub/b.md', 'B\n', ada);
    await files.makeFolder(space, 'proj/empty', ada);
    await files.remove(space, 'proj');
    expect(await files.at(space, 'proj')).toBeNull();

    const gone = await listed(space, ada);
    expect(gone.map((r) => r.path).sort()).toEqual(['proj/a.md', 'proj/sub/b.md']);
    const b = gone.find((r) => r.path === 'proj/sub/b.md')!;
    expect(await restore(space, b.id, ada)).toMatchObject({ status: 200, body: { path: 'proj/sub/b.md' } });
    expect(await files.at(space, 'proj')).toMatchObject({ kind: 'folder' });
    expect(await files.at(space, 'proj/sub')).toMatchObject({ kind: 'folder' });
    expect((await files.at(space, 'proj/sub/b.md'))!.content).toMatch(/B\n$/);
    expect((await call('GET', `/${space}/files?path=proj/sub`, ada)).body).toMatchObject({ entries: [expect.objectContaining({ name: 'b.md' })] });
    // The other file is still listed, and comes back next to it.
    expect((await listed(space, ada)).map((r) => r.path)).toEqual(['proj/a.md']);
    expect((await restore(space, gone.find((r) => r.path === 'proj/a.md')!.id, ada)).status).toBe(200);
    expect((await call('GET', `/${space}/files?path=proj`, ada)).body!.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'a.md' }), expect.objectContaining({ name: 'sub' })]),
    );
  });

  it('two removed files that had one path: the second is refused while the first is back', async () => {
    const ada = await account('ada');
    const space = await personal(ada);
    await files.write(space, 'x.md', 'first\n', ada);
    const first = (await files.at(space, 'x.md'))!.id;
    await files.remove(space, 'x.md');
    await files.write(space, 'x.md', 'second\n', ada);
    const second = (await files.at(space, 'x.md'))!.id;
    expect(second).not.toBe(first);
    await files.remove(space, 'x.md');

    const gone = await listed(space, ada);
    // Last removed first.
    expect(gone.map((r) => r.id)).toEqual([second, first]);
    expect((await restore(space, first, ada)).status).toBe(200);
    expect((await files.at(space, 'x.md'))!.content).toMatch(/first\n$/);
    expect(await restore(space, second, ada)).toMatchObject({ status: 409, body: { kind: 'space-path-taken' } });
    expect((await files.at(space, 'x.md'))!.id).toBe(first);
    expect((await listed(space, ada)).map((r) => r.id)).toEqual([second]);
  });

  it('a path taken by a new file refuses the restore, and the new file is left alone', async () => {
    const ada = await account('ada');
    const space = await personal(ada);
    await files.write(space, 'y.md', 'old\n', ada);
    const old = (await files.at(space, 'y.md'))!.id;
    await files.remove(space, 'y.md');
    await files.write(space, 'y.md', 'new\n', ada);
    const res = await restore(space, old, ada);
    expect(res).toMatchObject({ status: 409, body: { kind: 'space-path-taken' } });
    expect((await files.at(space, 'y.md'))!.content).toMatch(/new\n$/);
    // A folder at the path takes it too.
    await files.write(space, 'z', 'z\n', ada);
    const z = (await files.at(space, 'z'))!.id;
    await files.remove(space, 'z');
    await files.makeFolder(space, 'z', ada);
    expect(await restore(space, z, ada)).toMatchObject({ status: 409, body: { kind: 'space-path-taken' } });
    expect(await files.at(space, 'z')).toMatchObject({ kind: 'folder' });
  });

  it('answers 404 to another person and to an admin, and for a node of another space', async () => {
    const ada = await account('ada');
    const bob = await account('bob');
    const admin = await account('admin');
    const space = await personal(ada);
    const bobs = await personal(bob);
    await files.write(space, 'secret.md', 'mine\n', ada);
    const id = (await files.at(space, 'secret.md'))!.id;
    await files.remove(space, 'secret.md');
    await files.write(bobs, 'b.md', 'bob\n', bob);
    const bobId = (await files.at(bobs, 'b.md'))!.id;
    await files.remove(bobs, 'b.md');

    for (const [who, extra] of [[bob, {}], [admin, { 'x-admin': '1' }]] as const) {
      expect((await call('GET', `/${space}/removed`, who, extra)).status).toBe(404);
      expect((await restore(space, id, who, extra)).status).toBe(404);
    }
    expect((await call('GET', `/${space}/removed`, null)).status).toBe(404);
    expect(await files.at(space, 'secret.md')).toBeNull();
    // Ada asks for Bob's node through her own space: no such removed file there.
    expect(await restore(space, bobId, ada)).toMatchObject({ status: 404, body: { kind: 'space-file-not-found' } });
    expect(await files.at(bobs, 'b.md')).toBeNull();
    expect(await files.bringBack(space, bobId, ada)).toBeNull();
    // A removed folder's node is no file to bring back.
    await files.write(space, 'f/g.md', 'g\n', ada);
    const folder = (await files.at(space, 'f'))!.id;
    await files.remove(space, 'f');
    expect(await files.bringBack(space, folder, ada)).toBeNull();
  });

  it('a restored file can be edited again, and each edit keeps a version', async () => {
    const ada = await account('ada');
    const space = await personal(ada);
    await files.write(space, 'e.md', 'one\n', ada);
    await files.write(space, 'e.md', (await files.at(space, 'e.md'))!.content!.replace('one', 'two'), ada);
    const id = (await files.at(space, 'e.md'))!.id;
    await files.remove(space, 'e.md');
    expect((await restore(space, id, ada)).status).toBe(200);
    const res = await fetch(`${base}/${space}/file`, {
      method: 'PUT',
      headers: { 'x-user': ada, 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'e.md', content: (await files.at(space, 'e.md'))!.content!.replace('two', 'three') }),
    });
    expect(res.status).toBe(200);
    expect((await files.at(space, 'e.md'))!.content).toMatch(/three\n$/);
    const list = await versions.list(id);
    expect(new Set(list.map((v) => v.version)).size).toBe(list.length);
  });

  it('a parent path now held by a file refuses the restore with a 4xx, not a 500', async () => {
    const ada = await account('ada');
    const space = await personal(ada);
    await files.write(space, 'p/q.md', 'q\n', ada);
    const id = (await files.at(space, 'p/q.md'))!.id;
    await files.remove(space, 'p');
    await files.write(space, 'p', 'a file now\n', ada);
    const res = await restore(space, id, ada);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(await files.at(space, 'p/q.md')).toBeNull();
  });

  it('is refused for a space kept in a repository', async () => {
    const ada = await account('ada');
    const space = await personal(ada);
    const inRepo = new SpaceFiles({
      nodes,
      versions,
      transact: (fn) => db.transaction((tx) => fn(tx)),
      repositoryOf: () => ({ key: 'primary' }) as never,
    });
    let caught: { status?: number; payload?: { kind?: string } } | null = null;
    await inRepo.bringBack(space, 'whatever', ada).catch((err) => { caught = err; });
    expect(caught).toMatchObject({ status: 400, payload: { kind: 'space-kept-in-repository' } });
  });

  it('no longer lists a file after the retention sweep has removed it', async () => {
    const ada = await account('ada');
    const space = await personal(ada);
    await files.write(space, 'old.md', 'old\n', ada);
    const id = (await files.at(space, 'old.md'))!.id;
    await files.remove(space, 'old.md');
    expect((await listed(space, ada)).map((r) => r.id)).toEqual([id]);

    // A sweep inside the window keeps it.
    await new NodeRetention({ versions, nodes, days: () => 365 }).maybeSweep();
    expect((await listed(space, ada)).map((r) => r.id)).toEqual([id]);
    // A year and a day later, it is gone for good.
    await new NodeRetention({ versions, nodes, days: () => 365, now: () => Date.now() + 366 * 24 * 60 * 60_000 }).maybeSweep();
    expect(await listed(space, ada)).toEqual([]);
    expect((await restore(space, id, ada)).status).toBe(404);
  });
});
