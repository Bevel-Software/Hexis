import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { databaseSpaceRef } from '../../shared/workspace-id.js';
import { startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * What a test of personal spaces on a deployment found (2026-12-18), through
 * the whole server: a share follows the file or folder it stands on, a
 * personal space says that it has no drafts however a draft is asked for, a
 * deleted one is not there, a skill in one is its owner's, and a space's name
 * has a longest length.
 */
describe.skipIf(!PG_ADMIN_URL)('a personal space: shares that follow their files, and refusals that say what is so', () => {
  let p: PersonalPlatform;
  let gus: Person;
  let bob: Person;
  let space: { id: string; name: string; defaultBranch: string };
  let ws: string;

  beforeAll(async () => {
    p = await startPersonalPlatform();
    gus = await p.person('gus@example.com', 'Gus Shares');
    bob = await p.person('bob@example.com', 'Bob Reads');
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
  const put = (who: Person, path: string, content: string, base = ws) => who.call('PUT', `${base}/file?${at(path)}`, { content });
  const read = (who: Person, path: string, base = ws) => who.call('GET', `${base}/file?${at(path)}`);
  const move = (who: Person, from: string, to: string, base = ws) =>
    who.call('PATCH', `${base}/file`, { oldPath: `${KB}/${from}`, newPath: `${KB}/${to}` });
  const remove = (who: Person, path: string, base = ws) => who.call('DELETE', `${base}/file?${at(path)}`);
  const grant = (who: Person, to: Person, path: string, kind: 'file' | 'folder', verb: string, base = ws) =>
    who.call('POST', `${base}/access/grant`, { path: `${KB}/${path}`, kind, verb, principal: { kind: 'user', email: to.email, displayName: to.email } });

  describe('a share stands on the file or folder, wherever it goes', () => {
    it('a shared folder that is renamed is still shared, and a new folder at the old path is not', async () => {
      ok(await put(gus, 'team/plan.md', 'the plan'));
      ok(await grant(gus, bob, 'team', 'folder', 'read'));
      expect((ok(await read(bob, 'team/plan.md')).content as string)).toContain('the plan');

      ok(await move(gus, 'team', 'crew'));
      // The share went with the folder.
      expect((ok(await read(bob, 'crew/plan.md')).content as string)).toContain('the plan');
      // A folder made where it was is a new one, shared with nobody.
      ok(await put(gus, 'team/salaries.md', 'never shared'));
      expect((await read(bob, 'team/salaries.md')).status).toBe(403);
    }, PG_TEST_TIMEOUT);

    it('a shared file that is renamed is still shared, and a new file at the old path is not', async () => {
      ok(await put(gus, 'offer.md', 'the offer'));
      ok(await grant(gus, bob, 'offer.md', 'file', 'read'));
      expect((ok(await read(bob, 'offer.md')).content as string)).toContain('the offer');

      ok(await move(gus, 'offer.md', 'offer-sent.md'));
      expect((ok(await read(bob, 'offer-sent.md')).content as string)).toContain('the offer');
      ok(await put(gus, 'offer.md', 'the next offer, never shared'));
      expect((await read(bob, 'offer.md')).status).toBe(403);
    }, PG_TEST_TIMEOUT);

    it('a shared file that is deleted takes its share with it: a new file at its path is not shared', async () => {
      ok(await put(gus, 'draft-letter.md', 'the letter'));
      ok(await grant(gus, bob, 'draft-letter.md', 'file', 'read'));
      ok(await read(bob, 'draft-letter.md'));

      ok(await remove(gus, 'draft-letter.md'));
      ok(await put(gus, 'draft-letter.md', 'another letter, never shared'));
      expect((await read(bob, 'draft-letter.md')).status).toBe(403);
    }, PG_TEST_TIMEOUT);

    it('a deleted file that is brought back is shared as it was', async () => {
      ok(await put(gus, 'minutes.md', 'the minutes'));
      ok(await grant(gus, bob, 'minutes.md', 'file', 'read'));
      ok(await remove(gus, 'minutes.md'));
      expect((await read(bob, 'minutes.md')).status).toBe(403);

      const removed = ok(await gus.call('GET', `/spaces/${space.id}/removed`)).removed as Array<{ id: string; path: string }>;
      const node = removed.find((entry) => entry.path === 'minutes.md')!;
      expect(node, JSON.stringify(removed)).toBeDefined();
      ok(await gus.call('POST', `/spaces/${space.id}/removed/${node.id}/restore`));
      expect((ok(await read(bob, 'minutes.md')).content as string)).toContain('the minutes');
    }, PG_TEST_TIMEOUT);

    it('the same in a space in a repository: the right to write goes with a renamed folder', async () => {
      const main = `/workspace/${encodeURIComponent('~primary~main')}`;
      ok(await put(p.admin, 'KnowledgeBase/squad/notes.md', '---\nid: squad-notes\n---\nnotes', main));
      expect((await put(bob, 'KnowledgeBase/squad/by-bob.md', '---\nid: by-bob\n---\nno', main)).status).toBe(403);
      ok(await grant(p.admin, bob, 'KnowledgeBase/squad', 'folder', 'write', main));
      ok(await put(bob, 'KnowledgeBase/squad/by-bob.md', '---\nid: by-bob\n---\nyes', main));

      ok(await move(p.admin, 'KnowledgeBase/squad', 'KnowledgeBase/guild', main));
      ok(await put(bob, 'KnowledgeBase/guild/by-bob.md', '---\nid: by-bob\n---\nstill', main));
      ok(await put(p.admin, 'KnowledgeBase/squad/fresh.md', '---\nid: squad-fresh\n---\nfresh', main));
      expect((await put(bob, 'KnowledgeBase/squad/fresh.md', '---\nid: squad-fresh\n---\ntaken', main)).status).toBe(403);
    }, PG_TEST_TIMEOUT);
  });

  describe('a draft or a change request asked of it', () => {
    const NO_DRAFTS = 'has no git repository, so it has no drafts and no change requests. A change to it applies at once.';
    const refused = (res: Answer): void => {
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body).toMatchObject({ kind: 'space-not-reachable' });
      expect(String(res.body.error)).toContain(NO_DRAFTS);
      // The reference of its one branch is the platform's, not a name a person reads.
      expect(JSON.stringify(res.body)).not.toContain(space.id);
    };

    it('the app is told that the space has no drafts', async () => {
      refused(await gus.call('POST', `${ws}/workflow/branches`, { name: 'gus/idea' }));
    }, PG_TEST_TIMEOUT);

    it('an agent that names the branch of the space is told the same as one that names the space', async () => {
      refused(await gus.tool('create_branch', { name: 'gus/idea', branch: 'main', space: space.name }));
      refused(await gus.tool('create_branch', { name: 'gus/idea', branch: space.defaultBranch }));
      refused(await gus.tool('open_change_request', { sourceBranch: space.defaultBranch, targetBranch: 'main', title: 'From my space' }));
      refused(await gus.tool('open_change_request', { sourceBranch: 'main', targetBranch: space.defaultBranch, title: 'Into my space' }));
    }, PG_TEST_TIMEOUT);
  });

  describe('a personal space that was deleted', () => {
    it('is not there: its files answer as those of a space that never was', async () => {
      const cyd = await p.person('cyd@example.com', 'Cyd Leaves');
      const gone = ok(await cyd.call('POST', '/spaces/personal', { app: 'knowledge' })).space as typeof space;
      const there = `/workspace/${encodeURIComponent(gone.defaultBranch)}`;
      ok(await put(cyd, 'note.md', 'a note', there));
      expect((await cyd.call('DELETE', `/spaces/${gone.id}`)).status).toBeLessThan(300);

      const never = `/workspace/${encodeURIComponent(databaseSpaceRef(randomUUID()))}`;
      for (const [method, url, body] of [
        ['GET', `/file?${at('note.md')}`, undefined],
        ['PUT', `/file?${at('note.md')}`, { content: 'again' }],
        ['GET', '/files', undefined],
        ['GET', `/access?${at('note.md')}`, undefined],
      ] as const) {
        const deleted = await cyd.call(method, `${there}${url}`, body);
        const unknown = await cyd.call(method, `${never}${url}`, body);
        expect(deleted.status, `${method} ${url}: ${JSON.stringify(deleted.body)}`).toBe(404);
        expect(unknown.status, `${method} ${url}: ${JSON.stringify(unknown.body)}`).toBe(404);
      }
    }, PG_TEST_TIMEOUT);
  });

  describe('a skill kept in a personal space', () => {
    it("is its owner's, asked in the space's own workspace at its path there: what the Library asks for \"Owned by me\"", async () => {
      const mine = ok(await gus.call('POST', '/spaces/personal', { app: 'skills' })).space as typeof space;
      const there = `/workspace/${encodeURIComponent(mine.defaultBranch)}`;
      ok(await put(gus, 'notes/SKILL.md', '---\nname: notes\ndescription: My notes\n---\nbody\n', there));
      const listed = ok(await gus.call('GET', '/skills')).skills as Array<{ name: string; path: string }>;
      expect(listed.map((s) => s.path)).toContain(`${mine.name}/notes`);

      const asks = (who: Person, verb: 'owner' | 'write') =>
        who.call('POST', `${there}/access/batch`, { paths: ['notes/SKILL.md'], verb });
      for (const verb of ['owner', 'write'] as const) {
        expect(ok(await asks(gus, verb)).results).toEqual({ 'notes/SKILL.md': true });
        expect(ok(await asks(bob, verb)).results).toEqual({ 'notes/SKILL.md': false });
      }
    }, PG_TEST_TIMEOUT);
  });

  describe("a space's name", () => {
    it('is refused past the length of a file name, when a space is renamed and when one is made', async () => {
      const long = 'n'.repeat(256);
      const renamed = await gus.call('PATCH', `/spaces/${space.id}`, { name: long });
      expect(renamed.status, JSON.stringify(renamed.body).slice(0, 300)).toBe(400);
      expect(renamed.body).toMatchObject({ kind: 'space-name-invalid', error: 'A space name cannot be longer than 255 bytes.' });
      const made = await p.admin.call('POST', '/spaces', { app: 'knowledge', name: long });
      expect(made.status, JSON.stringify(made.body).slice(0, 300)).toBe(400);
      expect(made.body).toMatchObject({ kind: 'space-name-invalid' });
      // Counted in bytes, as a part of a path is: 128 letters of two bytes each are one byte too many.
      expect((await gus.call('PATCH', `/spaces/${space.id}`, { name: '\u00e9'.repeat(128) })).status).toBe(400);
      // The longest that is allowed still is.
      ok(await gus.call('PATCH', `/spaces/${space.id}`, { name: 'n'.repeat(255) }));
      ok(await gus.call('PATCH', `/spaces/${space.id}`, { name: space.name }));
    }, PG_TEST_TIMEOUT);
  });
});
