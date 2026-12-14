import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { CALLER, KB, routesWorld, rulesFile, type RoutesWorld } from './access-routes-world.js';

/**
 * A refused removal never takes an earlier grant with it. A grant is in the
 * rules when its request answers. A removal that is refused afterwards, on
 * the same folder, changes no rule: the person granted keeps the access.
 */

const BOB = { kind: 'user' as const, email: 'bob@bevel.software', displayName: 'Bob' };

describe('a refused removal keeps an earlier grant on the same folder', () => {
  let h: RoutesWorld;

  beforeEach(async () => {
    h = await routesWorld({
      roles: { Admin: [CALLER.email] },
      files: {
        'access.md': rulesFile('write:\n  - Admin'),
        'Sales/access.md': rulesFile('write:\n  - Admin'),
        'Sales/Child/Page.md': '# Page\n',
        'Sales/Child/Deeper/Page.md': '# Page\n',
      },
    });
  });

  afterEach(async () => {
    await h.close();
  });

  /** The changes recorded since the world was made: what the routes did. */
  const recorded = async (): Promise<string[]> =>
    (await h.rules.changes({ limit: 50 })).map((change) => change.action).filter((action) => action !== 'import');

  const REFUSALS = [
    {
      name: 'stale-ancestor (409)',
      folder: 'Sales',
      status: 409,
      kind: 'stale-ancestor',
      // Write never came from Sales: the grant below gives read.
      revoke: { path: `${KB}/Sales/Child`, kind: 'folder', principal: BOB, verb: 'write', mode: 'remove-from-parent', ancestor: `${KB}/Sales` },
    },
    {
      name: 'admin-root-write (403)',
      folder: '',
      status: 403,
      kind: 'admin-root-write',
      revoke: { path: KB, kind: 'folder', principal: { kind: 'role', role: 'Admin' }, verb: 'write' },
    },
  ] as const;

  for (const r of REFUSALS) {
    it(`grant, then an immediately refused ${r.name}: the grant stays`, async () => {
      const grant = await h.post('grant', { path: r.folder ? `${KB}/${r.folder}` : KB, kind: 'folder', verb: 'read', principal: BOB });
      expect(grant.status).toBe(200);
      expect(await h.rulesAt(r.folder)).toEqual([`read ${BOB.email}`, 'write role/Admin']);
      const granted = await h.allRules();

      const refused = await h.post('revoke', r.revoke);
      expect(refused.status).toBe(r.status);
      expect(((await refused.json()) as { kind?: string }).kind).toBe(r.kind);

      expect(await h.allRules()).toBe(granted);
      expect(await h.access.canRead(primaryBranch('main'), BOB.email, 'Sales/Child/Page.md')).toBe(true);
      // And the record of changes holds the grant alone.
      expect(await recorded()).toEqual(['grant']);
    });

    it(`a ${r.name} on its own changes no rule and records nothing`, async () => {
      const before = await h.allRules();
      const refused = await h.post('revoke', r.revoke);
      expect(refused.status).toBe(r.status);
      expect(await h.allRules()).toBe(before);
      expect(await recorded()).toEqual([]);
      expect(h.emitted).not.toHaveBeenCalled();
    });
  }

  it('a refusal on a folder with no rules leaves it with none', async () => {
    const res = await h.post('revoke', {
      path: `${KB}/Sales/Child/Deeper`,
      kind: 'folder',
      principal: BOB,
      mode: 'remove-from-parent',
      ancestor: `${KB}/Sales/Child`,
    });
    expect(res.status).toBe(409);
    expect(await h.rulesAt('Sales/Child')).toEqual([]);
    expect(await recorded()).toEqual([]);
  });
});
