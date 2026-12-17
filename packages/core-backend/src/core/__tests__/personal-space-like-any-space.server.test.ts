import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * A personal space is kept in the database, and nothing above the storage
 * knows: the routes the app uses for every space read and change it, and the
 * access rules say who else may. It has no drafts, and keeps no file that is
 * not text.
 */
describe.skipIf(!PG_ADMIN_URL)('a personal space through the routes of every space', () => {
  let p: PersonalPlatform;
  let gus: Person;
  let bob: Person;
  let space: { id: string; name: string; defaultBranch: string; folder: string; owned: boolean };
  let ws: string;

  beforeAll(async () => {
    p = await startPersonalPlatform();
    gus = await p.person('gus@example.com', 'Gus Routes');
    bob = await p.person('bob@example.com', 'Bob Other');
    space = ok(await gus.call('POST', '/spaces/personal', { app: 'knowledge' })).space as typeof space;
    ws = `/workspace/${encodeURIComponent(space.defaultBranch)}`;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const ok = (res: Answer, status = 200): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body;
  };
  const KB = 'knowledge-base';
  const at = (path: string) => `path=${encodeURIComponent(`${KB}/${path}`)}`;
  const put = (who: Person, path: string, content: string) => who.call('PUT', `${ws}/file?${at(path)}`, { content });
  const read = (who: Person, path: string) => who.call('GET', `${ws}/file?${at(path)}`);
  const tree = async (who: Person) => JSON.stringify(ok(await who.call('GET', `${ws}/files`)));
  const listedFor = async (who: Person) => (ok(await who.call('GET', '/spaces')).spaces as Array<{ id: string }>).some((s) => s.id === space.id);

  it('opens, lists, saves, moves and deletes as any space does', async () => {
    expect(space).toMatchObject({ folder: '', owned: true });
    ok(await gus.call('GET', `/workspace?branch=${encodeURIComponent(space.defaultBranch)}`));
    ok(await put(gus, 'notes/a.md', 'first'));
    expect(await tree(gus)).toContain(`${KB}/notes/a.md`);
    expect((ok(await read(gus, 'notes/a.md')).content as string)).toContain('first');
    ok(await gus.call('POST', `${ws}/directory`, { path: `${KB}/archive` }));
    ok(await gus.call('PATCH', `${ws}/file`, { oldPath: `${KB}/notes/a.md`, newPath: `${KB}/archive/a.md` }));
    expect((await read(gus, 'notes/a.md')).status).toBe(404);
    expect((ok(await read(gus, 'archive/a.md')).content as string)).toContain('first');
    ok(await gus.call('DELETE', `${ws}/file?${at('archive/a.md')}`));
    expect((await read(gus, 'archive/a.md')).status).toBe(404);
  }, PG_TEST_TIMEOUT);

  it('answers what the app asks git of any space before it opens a page, and before and after an edit', async () => {
    const branch = space.defaultBranch;
    expect(ok(await gus.call('GET', `${ws}/workflow/branch-status`))).toEqual({ branch, hasUpstream: true, unmergedFromUpstream: false });
    expect(ok(await gus.call('GET', `${ws}/workflow/branches?fresh=1`))).toEqual([{ name: branch, isProtected: true, hasRemote: true }]);
    ok(await gus.call('POST', `${ws}/workflow/update-from-remote`));
    expect(ok(await gus.call('GET', `${ws}/workflow/pending-changes`))).toEqual({ paths: [] });
    expect(ok(await gus.call('GET', `${ws}/workflow/fork-base?branch=${encodeURIComponent(branch)}`))).toEqual({ base: null });

    ok(await put(gus, 'locked.md', 'before'));
    const lock = { branch, path: `${KB}/locked.md` };
    ok(await gus.call('POST', `${ws}/workflow/locks`, lock));
    ok(await put(gus, 'locked.md', 'after'));
    ok(await gus.call('POST', `${ws}/workflow/locks/checkpoint`, lock));
    ok(await gus.call('POST', `${ws}/workflow/locks/heartbeat`, lock));
    const released = await gus.call('DELETE', `${ws}/workflow/locks?${at('locked.md')}&branch=${encodeURIComponent(branch)}`, lock);
    expect(released.status, JSON.stringify(released.body)).toBeLessThan(300);
    expect((ok(await read(gus, 'locked.md')).content as string)).toContain('after');
  }, PG_TEST_TIMEOUT);

  it('tells the open file trees of a file an agent wrote, and of one brought back', async () => {
    const told: string[] = [];
    const off = p.core.eventBus.onEmit((event) => {
      if (event.kind === 'fs-tree-changed') told.push(event.branch);
    }, 'origin-worker');
    try {
      ok(await gus.tool('write_file', { branch: 'main', path: `${KB}/${space.name}/by-agent.md`, content: 'written' }));
      expect(told).toContain(space.defaultBranch);

      ok(await gus.call('DELETE', `${ws}/file?${at('by-agent.md')}`));
      const removed = ok(await gus.call('GET', `/spaces/${space.id}/removed`)).removed as Array<{ id: string; path: string }>;
      told.length = 0;
      ok(await gus.call('POST', `/spaces/${space.id}/removed/${removed.find((file) => file.path === 'by-agent.md')!.id}/restore`));
      expect(told).toContain(space.defaultBranch);
    } finally {
      off();
    }
  }, PG_TEST_TIMEOUT);

  it('a file of a space in a repository, saved a moment ago, is renamed by the same route', async () => {
    const main = `/workspace/${encodeURIComponent('~primary~main')}`;
    const file = (path: string) => `${main}/file?${at(path)}`;
    ok(await p.admin.call('PUT', file('KnowledgeBase/Old.md'), { content: 'kept' }));
    ok(await p.admin.call('PATCH', `${main}/file`, { oldPath: `${KB}/KnowledgeBase/Old.md`, newPath: `${KB}/KnowledgeBase/Sub/New.md` }));
    expect((await p.admin.call('GET', file('KnowledgeBase/Old.md'))).status).toBe(404);
    expect((ok(await p.admin.call('GET', file('KnowledgeBase/Sub/New.md'))).content as string)).toContain('kept');
    // Onto a file that is there: refused, and both stay.
    ok(await p.admin.call('PUT', file('KnowledgeBase/Other.md'), { content: 'other' }));
    const taken = await p.admin.call('PATCH', `${main}/file`, { oldPath: `${KB}/KnowledgeBase/Other.md`, newPath: `${KB}/KnowledgeBase/Sub/New.md` });
    expect(taken.status).toBe(409);
    expect((ok(await p.admin.call('GET', file('KnowledgeBase/Sub/New.md'))).content as string)).toContain('kept');
  }, PG_TEST_TIMEOUT);

  it('is closed to everyone but its owner, an Admin included, until the owner shares it; then the rules decide', async () => {
    ok(await put(gus, 'shared/plan.md', 'the plan'));
    ok(await put(gus, 'secret.md', 'the secret'));
    for (const other of [bob, p.admin]) {
      expect(await listedFor(other)).toBe(false);
      expect((await read(other, 'secret.md')).status).toBe(403);
      expect((await put(other, 'secret.md', 'taken over')).status).toBe(403);
      expect(await tree(other)).not.toContain('secret.md');
    }

    const grant = (path: string, kind: 'file' | 'folder', verb: string) =>
      gus.call('POST', `${ws}/access/grant`, { path: `${KB}${path ? `/${path}` : ''}`, kind, verb, principal: { kind: 'user', email: bob.email, displayName: 'Bob Other' } });
    ok(await grant('shared', 'folder', 'read'));
    expect((ok(await read(bob, 'shared/plan.md')).content as string)).toContain('the plan');
    expect((await put(bob, 'shared/plan.md', 'mine now')).status).toBe(403);
    expect((await read(bob, 'secret.md')).status).toBe(403);
    expect(await tree(bob)).toContain(`${KB}/shared/plan.md`);
    expect(await tree(bob)).not.toContain('secret.md');
    // An agent of his reads what he may, and no more.
    ok(await bob.tool('read_file', { branch: 'main', path: `${KB}/${space.name}/shared/plan.md` }));
    expect((await bob.tool('read_file', { branch: 'main', path: `${KB}/${space.name}/secret.md` })).status).toBe(403);

    ok(await grant('', 'folder', 'write'));
    expect(await listedFor(bob)).toBe(true);
    ok(await put(bob, 'secret.md', 'changed together'));
    expect((ok(await read(gus, 'secret.md')).content as string)).toContain('changed together');
    // Shared, and still not his to rename or remove.
    expect((await bob.call('PATCH', `/spaces/${space.id}`, { name: 'Bob took it' })).status).toBe(403);
    expect((await bob.call('DELETE', `/spaces/${space.id}`)).status).toBe(403);
    expect(await listedFor(p.admin)).toBe(false);
  }, PG_TEST_TIMEOUT);

  it('keeps no file that is not text, and says what is needed for it', async () => {
    const res = await gus.raw('POST', `${ws}/upload?${at('logo.png')}`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    expect(res.status, res.bytes.toString('utf-8')).toBe(400);
    expect(res.bytes.toString('utf-8')).toContain('S3 bucket must be configured');
    expect(await tree(gus)).not.toContain('logo.png');
  }, PG_TEST_TIMEOUT);

  it('has no drafts, and says so', async () => {
    const res = await gus.tool('create_branch', { name: 'gus/idea', branch: 'main', space: space.name });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain('no drafts');
  }, PG_TEST_TIMEOUT);
});
