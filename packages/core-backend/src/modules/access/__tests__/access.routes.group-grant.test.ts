import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, afterEach } from 'vitest';

import { CALLER, KB, routesWorld, rulesFile, type RoutesWorld, type RoutesWorldSeed } from './access-routes-world.js';

/**
 * Group and role principals on the share routes, over the real access
 * service: which rule a grant leaves (a group as the group, a role as the
 * role, `everyone` as itself), who may name which group, what the suggest
 * route offers, and that a revoke takes away the one principal it names.
 */

const MEMBER = 'mia@bevel.software';
const OUTSIDER = 'otto@bevel.software';

/** A world whose caller is an Admin, with one folder, `Sales`. */
const asAdmin = (seed: RoutesWorldSeed = {}): Promise<RoutesWorld> =>
  routesWorld({
    ...seed,
    roles: { Admin: [CALLER.email], ...seed.roles },
    files: { 'Sales/Page.md': '# Page\n', ...seed.files },
  });

/** A world whose caller is no Admin and may write `Sales`. */
const asWriter = (seed: RoutesWorldSeed = {}): Promise<RoutesWorld> =>
  routesWorld({
    ...seed,
    roles: { Admin: ['root@bevel.software'], ...seed.roles },
    files: { 'Sales/access.md': rulesFile(`write:\n  - Alice <${CALLER.email}>`), 'Sales/Page.md': '# Page\n', ...seed.files },
  });

const CALLER_WRITES = `write ${CALLER.email}`;

describe('group principals on the share surface', () => {
  let h: RoutesWorld | null = null;
  afterEach(async () => {
    await h?.close();
    h = null;
  });

  it('grants read to a known group, as the group: its members read, and nobody else', async () => {
    h = await asAdmin({ groups: { 'GTM Team': [MEMBER], Product: [] } });
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'group', group: 'GTM Team' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read group/GTM Team']);
    expect(await h.access.canRead(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(true);
    expect(await h.access.canWrite(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(false);
    expect(await h.access.canRead(primaryBranch('main'), OUTSIDER, 'Sales/Page.md')).toBe(false);
    // Open clients are told that listings may have changed.
    expect(h.emitted).toHaveBeenCalledWith(expect.objectContaining({ kind: 'fs-tree-changed' }));
  });

  it('grants a role as the role', async () => {
    h = await asAdmin({ roles: { Sales: [MEMBER] } });
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'write', principal: { kind: 'role', role: 'Sales' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['write role/Sales']);
    expect(await h.access.canWrite(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(true);
  });

  it('grants the built-in everyone as itself, which is no role of the deployment', async () => {
    h = await asAdmin();
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'role', role: 'Everyone' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read everyone']);
    expect(await h.access.canRead(primaryBranch('main'), OUTSIDER, 'Sales/Page.md')).toBe(true);
  });

  it('404s an unknown group with a typed body', async () => {
    h = await asAdmin({ groups: { 'GTM Team': [] } });
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'group', group: 'Ghost Team' } });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ kind: 'unknown-group', group: 'Ghost Team' });
    expect(await h.rulesAt('Sales')).toEqual([]);
  });

  it('404s an unknown role with a typed body', async () => {
    h = await asAdmin();
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'write', principal: { kind: 'role', role: 'Ghost Role' } });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ kind: 'unknown-role', role: 'Ghost Role' });
    expect(await h.rulesAt('Sales')).toEqual([]);
  });

  it('a group sharing a role name is grantable: each lands as its own kind, side by side', async () => {
    h = await asAdmin({ roles: { Product: [] }, groups: { Product: [MEMBER] } });
    const asGroup = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'group', group: 'Product' } });
    expect(asGroup.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read group/Product']);
    const asRole = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'write', principal: { kind: 'role', role: 'Product' } });
    expect(asRole.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read group/Product', 'write role/Product']);
    // The group's member reads through the group and does not write through the role of the same name.
    expect(await h.access.canRead(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(true);
    expect(await h.access.canWrite(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(false);
  });

  it('suggest lists roles and groups without withholding a shared name, plus the deprecated plugins alias', async () => {
    h = await asAdmin({ roles: { Product: [] }, groups: { 'GTM Team': [], Product: [] } });
    const res = await h.get('/suggest?q=');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roles: string[]; groups: string[]; plugins: string[] };
    expect(body.groups).toEqual(['GTM Team', 'Product']);
    expect(body.roles).toEqual(['Everyone', 'Admin', 'Product']);
    expect(body.plugins).toEqual(body.roles);
  });

  it("suggest offers someone who is not an admin only the groups they are in, never another group's name", async () => {
    h = await asWriter({ groups: { 'GTM Team': [MEMBER], Product: [CALLER.email] } });
    const res = await h.get('/suggest?q=');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roles: string[]; groups: string[] };
    expect(body.groups).toEqual(['Product']);
    expect(body.roles).toEqual(['Everyone', 'Admin']); // roles are not withheld
  });

  it('suggest offers someone in no group, who is not an admin, no groups at all', async () => {
    h = await asWriter({ groups: { 'GTM Team': [MEMBER], Product: [] } });
    const body = (await (await h.get('/suggest?q=')).json()) as { groups: string[] };
    expect(body.groups).toEqual([]);
  });

  it('a non-admin grants to a group they are in', async () => {
    h = await asWriter({ groups: { 'GTM Team': [MEMBER], Product: [CALLER.email, MEMBER] } });
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'group', group: 'Product' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read group/Product', CALLER_WRITES]);
    expect(await h.access.canRead(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(true);
  });

  it('a group named with its group/ prefix is the same group', async () => {
    h = await asAdmin({ groups: { 'GTM Team': [MEMBER] } });
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'group', group: 'group/GTM Team' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read group/GTM Team']);
  });

  it('a non-admin granting to a group they are not in is refused exactly like an unknown group', async () => {
    h = await asWriter({ groups: { 'GTM Team': [MEMBER], Product: [CALLER.email] } });
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'group', group: 'GTM Team' } });
    // Same status, same body as a group that does not exist, with only the
    // name asked about differing: the route confirms no group name the
    // picker would not have offered.
    const ghost = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'group', group: 'Ghost Team' } });
    expect(res.status).toBe(404);
    expect(ghost.status).toBe(404);
    const hiddenBody = (await res.json()) as Record<string, unknown>;
    const ghostBody = (await ghost.json()) as Record<string, unknown>;
    expect(hiddenBody).toMatchObject({ kind: 'unknown-group', group: 'GTM Team' });
    expect(JSON.stringify(hiddenBody).replaceAll('GTM Team', 'Ghost Team')).toBe(JSON.stringify(ghostBody));
    expect(await h.rulesAt('Sales')).toEqual([CALLER_WRITES]);
    expect(await h.access.canRead(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(false);
  });

  it('revokes a group: its rule goes, and its members no longer read', async () => {
    h = await asAdmin({
      groups: { 'GTM Team': [MEMBER] },
      files: { 'Sales/access.md': rulesFile('read:\n  - group/GTM Team\n  - Admin') },
    });
    expect(await h.access.canRead(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(true);
    const res = await h.post('revoke', { path: `${KB}/Sales`, kind: 'folder', principal: { kind: 'group', group: 'GTM Team' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read role/Admin']);
    expect(await h.access.canRead(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(false);
  });

  it('a revoke that names a group that does not exist changes nothing and says so', async () => {
    h = await asAdmin({ files: { 'Sales/access.md': rulesFile('read:\n  - Admin') } });
    const before = await h.allRules();
    const res = await h.post('revoke', { path: `${KB}/Sales`, kind: 'folder', principal: { kind: 'group', group: 'Vanished Team' } });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ kind: 'unknown-principal' });
    expect(await h.allRules()).toBe(before);
  });

  it('revoking a role takes the role away and leaves the others', async () => {
    h = await asAdmin({
      roles: { Sales: [MEMBER] },
      // The bare name and the prefixed one are the same role.
      files: { 'Sales/access.md': rulesFile('write:\n  - Sales\n  - role/Sales\n  - Admin') },
    });
    expect(await h.rulesAt('Sales')).toEqual(['write role/Admin', 'write role/Sales']);
    const res = await h.post('revoke', { path: `${KB}/Sales`, kind: 'folder', principal: { kind: 'role', role: 'Sales' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['write role/Admin']);
    expect(await h.access.canWrite(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(false);
  });
});

describe('token kinds at the route boundary', () => {
  let h: RoutesWorld | null = null;
  afterEach(async () => {
    await h?.close();
    h = null;
  });

  it("granting 'role/Everyone' is the built-in everyone, never a role of that name", async () => {
    h = await asAdmin();
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'role', role: 'role/Everyone' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read everyone']);
  });

  it("granting 'role/Everyone' a verb other than read is refused like the bare spelling", async () => {
    h = await asAdmin();
    for (const role of ['role/Everyone', 'Everyone']) {
      const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'write', principal: { kind: 'role', role } });
      expect(res.status).toBe(400);
    }
    expect(await h.rulesAt('Sales')).toEqual([]);
    expect(await h.access.canWrite(primaryBranch('main'), OUTSIDER, 'Sales/Page.md')).toBe(false);
  });

  it("revoking 'role/Everyone' takes an everyone grant away", async () => {
    h = await asAdmin({ files: { 'Sales/access.md': rulesFile('read:\n  - everyone\n  - Admin') } });
    expect(await h.access.canRead(primaryBranch('main'), OUTSIDER, 'Sales/Page.md')).toBe(true);
    const res = await h.post('revoke', { path: `${KB}/Sales`, kind: 'folder', principal: { kind: 'role', role: 'role/Everyone' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read role/Admin']);
    expect(await h.access.canRead(primaryBranch('main'), OUTSIDER, 'Sales/Page.md')).toBe(false);
  });

  it('granting a group that shares the name of a role already granted is not swallowed as a repeat', async () => {
    h = await asAdmin({
      roles: { Product: [] },
      groups: { Product: [MEMBER] },
      files: { 'Sales/access.md': rulesFile('read:\n  - role/Product') },
    });
    expect(await h.access.canRead(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(false);
    const res = await h.post('grant', { path: `${KB}/Sales`, kind: 'folder', verb: 'read', principal: { kind: 'group', group: 'Product' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['read group/Product', 'read role/Product']);
    expect(await h.access.canRead(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(true);
  });

  const BOTH = rulesFile('write:\n  - role/Product\n  - group/Product');
  const ROLE_MEMBER = 'rae@bevel.software';

  it("revoking the role while a group of the same name is granted leaves the group's grant", async () => {
    h = await asAdmin({ roles: { Product: [ROLE_MEMBER] }, groups: { Product: [MEMBER] }, files: { 'Sales/access.md': BOTH } });
    const res = await h.post('revoke', { path: `${KB}/Sales`, kind: 'folder', principal: { kind: 'role', role: 'Product' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['write group/Product']);
    expect(await h.access.canWrite(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(true);
    expect(await h.access.canWrite(primaryBranch('main'), ROLE_MEMBER, 'Sales/Page.md')).toBe(false);
  });

  it("revoking the group while a role of the same name is granted leaves the role's grant", async () => {
    h = await asAdmin({ roles: { Product: [ROLE_MEMBER] }, groups: { Product: [MEMBER] }, files: { 'Sales/access.md': BOTH } });
    const res = await h.post('revoke', { path: `${KB}/Sales`, kind: 'folder', principal: { kind: 'group', group: 'Product' } });
    expect(res.status).toBe(200);
    expect(await h.rulesAt('Sales')).toEqual(['write role/Product']);
    expect(await h.access.canWrite(primaryBranch('main'), MEMBER, 'Sales/Page.md')).toBe(false);
    expect(await h.access.canWrite(primaryBranch('main'), ROLE_MEMBER, 'Sales/Page.md')).toBe(true);
  });
});
