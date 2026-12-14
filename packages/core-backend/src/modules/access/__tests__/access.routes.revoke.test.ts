import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, afterEach } from 'vitest';

import { ADMIN_ROOT_WRITE_MESSAGE } from '../access-mutation.service.js';
import { CALLER, KB, routesWorld, rulesFile, type RoutesWorld, type RoutesWorldSeed } from './access-routes-world.js';

/**
 * The revoke route over the real access service: how it sorts a revoke (the
 * rule is on the target, it comes from a folder above, there is none), its
 * two other modes, who may use each, and what every answer leaves in the
 * rules.
 */

const BOB = { kind: 'user' as const, email: 'bob@bevel.software', displayName: 'Bob' };
const BOB_SOURCES = `u:${BOB.email}`;
const DEAL = 'Sales/Deal.md';

const page = (frontmatter = ''): string => `---\nnodeType: process\n${frontmatter}---\n# Deal\n`;
const bobHas = (verb: string): string => `${verb}:\n  - Bob <${BOB.email}>\n`;

/** A world whose caller is an Admin, so may change the rules anywhere they read. */
const asAdmin = (files: Record<string, string>, seed: RoutesWorldSeed = {}): Promise<RoutesWorld> =>
  routesWorld({ ...seed, roles: { Admin: [CALLER.email], ...seed.roles }, files });

/** A world whose caller is no Admin: they hold what the files give them. */
const asPerson = (files: Record<string, string>): Promise<RoutesWorld> =>
  routesWorld({ roles: { Admin: ['root@bevel.software'] }, files });

describe('POST /access/revoke', () => {
  let h: RoutesWorld | null = null;
  afterEach(async () => {
    await h?.close();
    h = null;
  });

  const revoke = (body: unknown) => h!.post('revoke', body);

  describe('default mode: sort the revoke', () => {
    it('a rule on the target: 200, and the rule is gone', async () => {
      h = await asAdmin({ 'Sales/access.md': rulesFile(bobHas('write')), [DEAL]: page() });
      expect(await h.access.canWrite(primaryBranch('main'), BOB.email, DEAL)).toBe(true);
      const res = await revoke({ path: `${KB}/Sales`, kind: 'folder', principal: BOB });
      expect(res.status).toBe(200);
      expect(await h.rulesAt('Sales')).toEqual([]);
      expect(await h.access.canWrite(primaryBranch('main'), BOB.email, DEAL)).toBe(false);
      // Nobody left with a source of their own.
      expect(((await res.json()) as { sources: Record<string, unknown> }).sources[BOB_SOURCES]).toBeUndefined();
      expect(h.emitted).toHaveBeenCalledWith(expect.objectContaining({ kind: 'fs-tree-changed' }));
    });

    it('a rule on the target and one on a folder above: 200, the first is gone, and the view names the folder as what is left', async () => {
      h = await asAdmin({ 'Sales/access.md': rulesFile(bobHas('write')), [DEAL]: page(bobHas('write')) });
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB });
      expect(res.status).toBe(200);
      expect(await h.rulesAt(DEAL)).toEqual([]);
      expect(await h.rulesAt('Sales')).toEqual([`write ${BOB.email}`]);
      const body = (await res.json()) as { sources: Record<string, { write?: unknown }> };
      expect(body.sources[BOB_SOURCES]!.write).toEqual([{ kind: 'ancestor', path: 'Sales' }]);
    });

    it('a rule only on a folder above: 409 inherited with where it comes from, and nothing changes', async () => {
      h = await asAdmin({ 'Sales/access.md': rulesFile(bobHas('write')), [DEAL]: page() });
      const before = await h.allRules();
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB });
      expect(res.status).toBe(409);
      const body = (await res.json()) as { kind: string; sources: { write?: unknown } };
      expect(body.kind).toBe('inherited');
      expect(body.sources.write).toEqual([{ kind: 'ancestor', path: 'Sales' }]);
      expect(await h.allRules()).toBe(before);
      expect(h.emitted).not.toHaveBeenCalled();
    });

    it('one verb that comes from a folder above, beside another verb on the target: 409 inherited, and the other verb stays', async () => {
      // The Share dialog's case: download is on the file, write comes from the folder, and "Can edit" is unticked.
      h = await asAdmin({ 'Sales/access.md': rulesFile(bobHas('write')), [DEAL]: page(bobHas('download')) });
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB, verb: 'write' });
      expect(res.status).toBe(409);
      const body = (await res.json()) as { kind: string; sources: { write?: unknown } };
      expect(body.kind).toBe('inherited');
      expect(body.sources.write).toEqual([{ kind: 'ancestor', path: 'Sales' }]);
      expect(await h.rulesAt(DEAL)).toEqual([`download ${BOB.email}`]);
    });

    it('access held only through everyone: 200 with nothing changed, never a 409', async () => {
      h = await asAdmin({ 'Sales/access.md': rulesFile('read:\n  - everyone'), [DEAL]: page() });
      const before = await h.allRules();
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB });
      expect(res.status).toBe(200);
      expect(await h.allRules()).toBe(before);
      expect(await h.access.canRead(primaryBranch('main'), BOB.email, DEAL)).toBe(true);
    });

    it('no access anywhere: 200 with nothing changed', async () => {
      h = await asAdmin({ 'Sales/access.md': rulesFile('write:\n  - Admin'), [DEAL]: page() });
      const before = await h.allRules();
      const res = await revoke({ path: `${KB}/Sales`, kind: 'folder', principal: BOB });
      expect(res.status).toBe(200);
      expect(await h.allRules()).toBe(before);
    });

    it('refuses 403 when the caller cannot write the target, and changes nothing', async () => {
      h = await asPerson({ 'Sales/access.md': rulesFile(`read:\n  - everyone\n${bobHas('write')}`), [DEAL]: page() });
      const before = await h.allRules();
      const res = await revoke({ path: `${KB}/Sales`, kind: 'folder', principal: BOB });
      expect(res.status).toBe(403);
      expect(await h.allRules()).toBe(before);
      expect(await h.access.canWrite(primaryBranch('main'), BOB.email, DEAL)).toBe(true);
    });
  });

  describe('mode: remove-from-parent', () => {
    it('is gated on the folder above, not the target: writing the target is not enough', async () => {
      h = await asPerson({
        'Sales/access.md': rulesFile(`read:\n  - everyone\n${bobHas('write')}`),
        [DEAL]: page(`write:\n  - Alice <${CALLER.email}>\n`),
      });
      expect(await h.access.canWrite(primaryBranch('main'), CALLER.email, DEAL)).toBe(true);
      expect(await h.access.canWrite(primaryBranch('main'), CALLER.email, 'Sales')).toBe(false);
      const before = await h.allRules();
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB, mode: 'remove-from-parent', ancestor: 'Sales' });
      expect(res.status).toBe(403);
      expect(await h.allRules()).toBe(before);
    });

    it('409 stale-ancestor when the access no longer comes from the folder named, and nothing changes', async () => {
      h = await asAdmin({ 'Sales/access.md': rulesFile('write:\n  - Admin'), [DEAL]: page() });
      const before = await h.allRules();
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB, mode: 'remove-from-parent', ancestor: 'Sales' });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { kind: string }).kind).toBe('stale-ancestor');
      expect(await h.allRules()).toBe(before);
      expect(h.emitted).not.toHaveBeenCalled();
    });

    it('takes the rule off the folder above when the access still comes from it', async () => {
      h = await asAdmin({ 'Sales/access.md': rulesFile(bobHas('write')), [DEAL]: page() });
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB, mode: 'remove-from-parent', ancestor: 'Sales' });
      expect(res.status).toBe(200);
      expect(await h.rulesAt('Sales')).toEqual([]);
      expect(await h.access.canWrite(primaryBranch('main'), BOB.email, DEAL)).toBe(false);
    });

    it('requires a folder in the body, and says so without naming the field', async () => {
      h = await asAdmin({ [DEAL]: page() });
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB, mode: 'remove-from-parent' });
      expect(res.status).toBe(400);
      const { error } = (await res.json()) as { error: string };
      expect(error).toBe('Choose the folder to remove this access from, then try again.');
      expect(error).not.toMatch(/ancestor|remove-from-parent/);
    });

    describe('the top of the space as the folder above', () => {
      const ROOT = rulesFile(`write:\n  - Admin\n${bobHas('write').slice('write:\n'.length)}`);
      const FILES = { 'access.md': ROOT, 'qa-rora/G/Page.md': '# Page\n' };

      // The dialog names the top as the empty path; the knowledge base's folder name is its other spelling.
      for (const ancestor of ['', KB]) {
        it(`ancestor ${JSON.stringify(ancestor)} takes the grant off the top`, async () => {
          h = await asAdmin(FILES);
          expect(await h.rulesAt('')).toEqual([`write ${BOB.email}`, 'write role/Admin']);
          const res = await revoke({ path: `${KB}/qa-rora/G`, kind: 'folder', principal: BOB, mode: 'remove-from-parent', ancestor });
          expect(res.status).toBe(200);
          expect(await h.rulesAt('')).toEqual(['write role/Admin']);
          expect(await h.access.canWrite(primaryBranch('main'), BOB.email, 'qa-rora/G/Page.md')).toBe(false);
        });
      }

      it('refuses the Admin role with the admin-root-write message and leaves the top unchanged', async () => {
        h = await asAdmin(FILES);
        const before = await h.allRules();
        const res = await revoke({
          path: `${KB}/qa-rora/G`,
          kind: 'folder',
          principal: { kind: 'role', role: 'Admin' },
          mode: 'remove-from-parent',
          ancestor: '',
        });
        expect(res.status).toBe(403);
        const body = (await res.json()) as { error: string; kind: string };
        expect(body.kind).toBe('admin-root-write');
        expect(body.error).toBe(ADMIN_ROOT_WRITE_MESSAGE);
        expect(await h.allRules()).toBe(before);
      });
    });
  });

  describe('mode: deny-here', () => {
    it('denies the person on the target, and they hold nothing there any more', async () => {
      h = await asAdmin({ 'Sales/access.md': rulesFile(bobHas('write')), [DEAL]: page(), 'Sales/Other.md': page() });
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB, mode: 'deny-here' });
      expect(res.status).toBe(200);
      expect(await h.rulesAt(DEAL)).toEqual(['download', 'owner', 'read', 'write'].map((verb) => `deny ${verb} ${BOB.email}`));
      expect(await h.access.canRead(primaryBranch('main'), BOB.email, DEAL)).toBe(false);
      expect(await h.access.canWrite(primaryBranch('main'), BOB.email, DEAL)).toBe(false);
      // Only here: beside it the folder's grant still holds.
      expect(await h.access.canWrite(primaryBranch('main'), BOB.email, 'Sales/Other.md')).toBe(true);
    });

    it('409 deny-ineffective, with the rules as they were, when the denial would not take the access away', async () => {
      // Owner on the file confers write, and outranks a denial of write on the same file.
      h = await asAdmin({ [DEAL]: page(bobHas('owner')) });
      const before = await h.allRules();
      const res = await revoke({ path: `${KB}/${DEAL}`, kind: 'file', principal: BOB, mode: 'deny-here', verb: 'write' });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { kind: string }).kind).toBe('deny-ineffective');
      expect(await h.allRules()).toBe(before);
      expect(await h.access.canWrite(primaryBranch('main'), BOB.email, DEAL)).toBe(true);
    });
  });
});
