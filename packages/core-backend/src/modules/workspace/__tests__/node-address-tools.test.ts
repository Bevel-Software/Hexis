import { beforeEach, describe, expect, it } from 'vitest';
import type { AuthUser } from '@bevel-software/platform-shared';
import { seededRolesGroups } from '../../../__tests__/roles-groups.js';
import { accessOverMemory } from '../../../__tests__/real-access.js';
import { principalNodeKinds } from '../../access/principal-node-kinds.js';
import { GroupsAdminService } from '../../access/groups-admin.service.js';
import { AddressableKinds } from '../../nodes/index.js';
import type { MemoryRolesGroupsStore, RolesGroups } from '../../roles-groups/index.js';
import type { ToolContext } from '../../tool-helpers/index.js';
import { ToolError } from '../../tool-helpers/index.js';
import { createNodeAddressTools, type NodeAddressTools } from '../node-address-tools.js';

/**
 * Roles and groups through the file tools: `Nodes/role/<id>` and
 * `Nodes/group/<id>`. The tools' answers for a node address
 * (`createNodeAddressTools`) over the two registered kinds
 * (`principalNodeKinds`) and the real roles and groups, in memory.
 */

const KB = 'knowledge-base';
const MAIN = 'main';
const ADA: AuthUser = { id: 'u-ada', email: 'ada@x.io', name: 'Ada' };
const PAT: AuthUser = { id: 'u-pat', email: 'pat@x.io', name: 'Pat' };

describe('roles and groups through the file tools', () => {
  let rolesGroups: RolesGroups;
  let store: MemoryRolesGroupsStore;
  let tools: NodeAddressTools;
  let hooks: string[];

  beforeEach(async () => {
    ({ rolesGroups, store } = await seededRolesGroups({
      roles: { Admin: ['ada@x.io'], 'Usage Manager': ['uma@x.io', 'group:platform team'] },
      groups: { 'Platform Team': ['pia@x.io'], Design: [] },
    }));
    // No rule stands on the node of either kind, so an Admin reads and writes them and nobody else does.
    const { access, rules } = accessOverMemory(rolesGroups);
    const groups = new GroupsAdminService(rolesGroups, access, rules);
    const kinds = new AddressableKinds();
    for (const kind of principalNodeKinds({ rolesGroups, accessControl: access, groups })) kinds.register(kind);
    hooks = [];
    tools = createNodeAddressTools({
      kinds,
      kbDirName: KB,
      beforeRead: async (_ctx, _branch, path) => void hooks.push(`read ${path}`),
      beforeWrite: async (_ctx, branch, path) => void hooks.push(`write ${path}${branch === MAIN ? '' : ` on ${branch}`}`),
      modeOf: (args) => (args.mode as 'create' | 'overwrite' | 'update' | undefined) ?? 'create',
      decideWrite: (mode, path, exists) => {
        if (mode === 'create' && exists) throw new ToolError(`"${path}" already exists`, 409, { code: 'exists' });
        if (mode === 'update' && !exists) throw new ToolError(`"${path}" does not exist`, 404, { code: 'missing' });
        return mode === 'update' ? 'updated' : exists ? 'replaced' : 'created';
      },
    });
  });

  // Async, as the tool handler that calls `answer` is: an address that names nothing is refused as it is read.
  const call = async (tool: string, args: Record<string, unknown>, user: AuthUser = ADA) =>
    tools.answer(tool, { branch: MAIN, ...args }, { user } as ToolContext);
  const refusal = async (work: Promise<unknown> | undefined): Promise<{ status: number; message: string }> => {
    const err = await work!.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    return err as { status: number; message: string };
  };

  it('answers nothing for a call that names no node address: the tool\'s own handler runs', async () => {
    expect(await call('read_file', { path: `${KB}/KnowledgeBase/Page.md` })).toBeUndefined();
    expect(await call('list_files', { path: KB })).toBeUndefined();
    expect(await call('move_file', { src: `${KB}/a.md`, dest: `${KB}/NodesAndMore/b.md` })).toBeUndefined();
  });

  describe('reading, for an Admin', () => {
    it('lists Nodes, a kind, and reads a node as text', async () => {
      expect(await call('list_files', { path: `${KB}/Nodes` })).toEqual({
        path: `${KB}/Nodes`,
        entries: [
          { name: 'group', type: 'directory', canWrite: true },
          { name: 'role', type: 'directory', canWrite: true },
        ],
      });
      const roles = (await call('list_files', { path: `${KB}/Nodes/role` })) as { entries: { name: string; type: string }[] };
      expect(roles.entries.map((e) => [e.name, e.type])).toEqual([
        ['admin', 'file'],
        ['usage-manager', 'file'],
      ]);
      expect(await call('read_file', { path: `${KB}/Nodes/role/usage-manager` })).toEqual({
        path: `${KB}/Nodes/role/usage-manager`,
        content: 'name: Usage Manager\nmembers:\n  - uma@x.io\n  - group:platform team\n',
        canWrite: true,
      });
      expect(await call('read_file', { path: `${KB}/Nodes/group/platform-team`, offset: 6, limit: 13 })).toMatchObject({ content: 'Platform Team' });
      expect(hooks).toEqual([`read ${KB}/Nodes/role/usage-manager`, `read ${KB}/Nodes/group/platform-team`]);
    });

    it('stats a node, a kind and the root, and greps their content', async () => {
      expect(await call('file_stat', { path: `${KB}/Nodes/group/design` })).toMatchObject({
        name: 'design',
        type: 'file',
        contentMode: 'text',
        movable: false,
        deletable: true,
        access: { read: true, write: true },
      });
      expect(await call('file_stat', { path: `${KB}/Nodes/role/admin` })).toMatchObject({ deletable: false });
      expect(await call('file_stat', { path: `${KB}/Nodes/role` })).toMatchObject({ name: 'role', type: 'directory' });
      expect(await call('grep', { path: `${KB}/Nodes`, pattern: 'PIA@', ignore_case: true })).toEqual({
        matches: [{ path: `${KB}/Nodes/group/platform-team`, line: 3, text: '  - pia@x.io' }],
        truncated: false,
      });
      expect(await call('grep', { path: `${KB}/Nodes/role`, pattern: '^name: ' })).toMatchObject({ matches: [{ line: 1 }, { line: 1 }] });
    });

    it('answers not found for a node, a kind or a deeper path that is not there', async () => {
      for (const path of ['Nodes/role/ghost', 'Nodes/ticket', 'Nodes/ticket/1', 'Nodes/role/admin/more']) {
        expect(await refusal(call('read_file', { path: `${KB}/${path}` })), path).toMatchObject({ status: path === 'Nodes/ticket' ? 400 : 404 });
      }
      expect(await refusal(call('list_files', { path: `${KB}/Nodes/ticket` }))).toMatchObject({ status: 404 });
    });
  });

  it('shows someone who is not an Admin nothing: a role or a group is as good as absent', async () => {
    for (const [tool, path] of [
      ['list_files', 'Nodes'],
      ['list_files', 'Nodes/group'],
      ['read_file', 'Nodes/role/admin'],
      ['file_stat', 'Nodes/group/design'],
      ['grep', 'Nodes'],
      ['write_file', 'Nodes/group/design'],
      ['delete_file', 'Nodes/group/design'],
    ] as const) {
      expect(await refusal(call(tool, { path: `${KB}/${path}`, pattern: 'x', content: 'name: Design\nmembers: []\n', mode: 'overwrite' }, PAT)), `${tool} ${path}`).toMatchObject({
        status: 404,
      });
    }
    // And the root listing does not gain a `Nodes` folder for them.
    const listing = { path: KB, entries: [{ name: 'KnowledgeBase', type: 'directory', canWrite: false }] };
    expect(await tools.withNodesRoot(listing, { branch: MAIN, path: KB }, { user: PAT } as ToolContext)).toBe(listing);
    expect((await tools.withNodesRoot(listing, { branch: MAIN, path: KB }, { user: ADA } as ToolContext)).entries.map((e) => e.name)).toEqual(['KnowledgeBase', 'Nodes']);
    // Nodes outside a space are on no branch: the root of a draft lists them too (D117).
    expect((await tools.withNodesRoot(listing, { branch: 'ada/draft', path: KB }, { user: ADA } as ToolContext)).entries.map((e) => e.name)).toEqual(['KnowledgeBase', 'Nodes']);
    expect(await tools.withNodesRoot(listing, { branch: 'ada/draft', path: KB }, { user: PAT } as ToolContext)).toBe(listing);
    // Below the root, nothing is added.
    const below = { path: `${KB}/KnowledgeBase`, entries: [] };
    expect(await tools.withNodesRoot(below, { branch: MAIN, path: `${KB}/KnowledgeBase` }, { user: ADA } as ToolContext)).toBe(below);
  });

  describe('writing', () => {
    const DESIGN = `${KB}/Nodes/group/design`;
    const GROUPS_NOTE = 'Groups are not part of any draft: the change applies at once, for everyone who may see it, whatever branch you named.';

    it('changes a group\'s members with write_file and edit_file, at once, and keeps who saved it', async () => {
      expect(await call('write_file', { path: DESIGN, content: 'name: Design\nmembers:\n  - Dee@X.io\n', mode: 'overwrite' })).toEqual({
        path: DESIGN,
        bytes: 35,
        outcome: 'replaced',
        note: GROUPS_NOTE,
      });
      expect((await rolesGroups.current()).groups[1].members).toEqual(['dee@x.io']);
      expect(await call('edit_file', { path: DESIGN, old_string: 'dee@x.io', new_string: 'dee@x.io\n  - dan@x.io' })).toEqual({ path: DESIGN, replaced: 1, note: GROUPS_NOTE });
      expect((await rolesGroups.current()).groups[1].members).toEqual(['dee@x.io', 'dan@x.io']);
      expect(store.versionsOf('group', 'design').map((v) => v.savedBy)).toEqual([null, ADA.id, ADA.id]);
      expect(hooks.filter((h) => h.startsWith('write'))).toEqual([`write ${DESIGN}`, `write ${DESIGN}`]);
    });

    it('honours the write mode: create refuses a node that is there, update one that is not', async () => {
      expect(await refusal(call('write_file', { path: DESIGN, content: 'name: Design\nmembers: []\n' }))).toMatchObject({ status: 409 });
      expect(await refusal(call('write_file', { path: `${KB}/Nodes/group/new`, content: 'name: New\nmembers: []\n', mode: 'update' }))).toMatchObject({ status: 404 });
    });

    it('makes a new group at the address made from its name, and refuses another address', async () => {
      const content = 'name: Field Ops\nmembers:\n  - fay@x.io\n';
      const wrong = await refusal(call('write_file', { path: `${KB}/Nodes/group/ops`, content }));
      expect(wrong.message).toMatch(/Write "Field Ops" to Nodes\/group\/field-ops/);
      expect(await call('write_file', { path: `${KB}/Nodes/group/field-ops`, content })).toMatchObject({ path: `${KB}/Nodes/group/field-ops`, outcome: 'created' });
      expect((await rolesGroups.current()).groups.at(-1)).toEqual({ id: 'field-ops', name: 'Field Ops', members: ['fay@x.io'], synced: false });
    });

    it('refuses a group that is not well formed, a rename, a role\'s name, and nothing is saved', async () => {
      const before = (await rolesGroups.current()).stamp;
      expect((await refusal(call('write_file', { path: DESIGN, content: 'name: Design\nmembers:\n  - nobody\n', mode: 'overwrite' }))).message).toMatch(/not an email address/);
      expect((await refusal(call('write_file', { path: DESIGN, content: 'name: Studio\nmembers: []\n', mode: 'overwrite' }))).message).toMatch(/renamed on the Groups page/);
      expect((await refusal(call('write_file', { path: `${KB}/Nodes/group/admin`, content: 'name: Admin\nmembers: []\n' }))).message).toMatch(/is a role name/);
      expect((await refusal(call('edit_file', { path: DESIGN, old_string: 'absent', new_string: 'x' }))).message).toMatch(/old_string not found/);
      expect((await rolesGroups.current()).stamp).toBe(before);
    });

    it('changes a role\'s members and its groups, and never makes or renames a role', async () => {
      const ROLE = `${KB}/Nodes/role/usage-manager`;
      await call('write_file', { path: ROLE, content: 'name: Usage Manager\nmembers:\n  - uma@x.io\n  - una@x.io\n  - group:Design\n', mode: 'overwrite' });
      expect((await rolesGroups.current()).roles[1]).toMatchObject({ members: ['uma@x.io', 'una@x.io'], groups: ['design'] });

      const made = await refusal(call('write_file', { path: `${KB}/Nodes/role/reviewer`, content: 'name: Reviewer\nmembers: []\n' }));
      expect(made).toMatchObject({ status: 422 });
      expect(made.message).toMatch(/roles are set by the app and cannot be created/);
      expect((await refusal(call('write_file', { path: ROLE, content: 'name: Usage Boss\nmembers: []\n', mode: 'overwrite' }))).message).toMatch(/cannot be renamed/);
      expect((await rolesGroups.current()).roles.map((r) => r.name)).toEqual(['Admin', 'Usage Manager']);
    });

    it('refuses a role newly assigned to a group that does not exist, and leaves an old such assignment alone', async () => {
      const ROLE = `${KB}/Nodes/role/usage-manager`;
      const unknown = await refusal(call('write_file', { path: ROLE, content: 'name: Usage Manager\nmembers:\n  - group:ghosts\n', mode: 'overwrite' }));
      expect(unknown).toMatchObject({ status: 422 });
      expect(unknown.message).toMatch(/"group:ghosts" names no group/);
      // The group it was assigned to is deleted: the role is edited, the old assignment still written.
      await rolesGroups.edit(ADA, (d) => void (d.groups = d.groups.filter((g) => g.name !== 'Platform Team')));
      await call('edit_file', { path: ROLE, old_string: 'uma@x.io', new_string: 'una@x.io' });
      expect((await rolesGroups.current()).roles[1]).toMatchObject({ members: ['una@x.io'], groups: ['platform team'] });
    });

    it('refuses an Admin role left with no direct member', async () => {
      const err = await refusal(call('write_file', { path: `${KB}/Nodes/role/admin`, content: 'name: Admin\nmembers:\n  - group:design\n', mode: 'overwrite' }));
      expect(err.message).toMatch(/Admin role must keep at least one direct email member/);
      expect((await rolesGroups.current()).roles[0].members).toEqual(['ada@x.io']);
    });

    it('applies a write named on a draft at once, for everyone, and says so (D117)', async () => {
      const NOTE = 'Groups are not part of any draft: the change applies at once, for everyone who may see it, whatever branch you named.';
      const written = await call('write_file', { path: DESIGN, content: 'name: Design\nmembers:\n  - dee@x.io\n', mode: 'overwrite', branch: 'ada/draft' });
      expect(written).toMatchObject({ path: DESIGN, outcome: 'replaced', note: NOTE });
      // Applied: the roster everyone reads has it, and so does a read on the default branch.
      expect((await rolesGroups.current()).groups.find((g) => g.name === 'Design')?.members).toEqual(['dee@x.io']);
      expect(await call('read_file', { path: DESIGN })).toMatchObject({ content: 'name: Design\nmembers:\n  - dee@x.io\n' });
      // The hooks are asked with the branch the call named.
      expect(hooks).toContain(`write ${DESIGN} on ada/draft`);

      expect(await call('edit_file', { path: DESIGN, old_string: 'dee@x.io', new_string: 'dan@x.io', branch: 'ada/draft' })).toMatchObject({ replaced: 1, note: NOTE });
      expect(await call('read_file', { path: DESIGN, branch: 'other/draft' })).toMatchObject({ content: 'name: Design\nmembers:\n  - dan@x.io\n' });
      expect(await call('delete_file', { path: DESIGN, branch: 'ada/draft' })).toEqual({ path: DESIGN, deleted: true, note: NOTE });
      expect((await rolesGroups.current()).groups.map((g) => g.name)).not.toContain('Design');
    });

    it('says the same of a role written on the default branch', async () => {
      const ROLE = `${KB}/Nodes/role/usage-manager`;
      const answer = await call('edit_file', { path: ROLE, old_string: 'uma@x.io', new_string: 'una@x.io' });
      expect(answer).toMatchObject({ replaced: 1, note: 'Roles are not part of any draft: the change applies at once, for everyone who may see it, whatever branch you named.' });
    });

    it('still refuses someone who is not an Admin on a draft', async () => {
      expect(await refusal(call('write_file', { path: DESIGN, content: 'name: Design\nmembers: []\n', mode: 'overwrite', branch: 'pat/draft' }, PAT))).toMatchObject({ status: 404 });
    });

    it('deletes a group, taking it off every role, and never a role', async () => {
      expect(await call('delete_file', { path: `${KB}/Nodes/group/platform-team` })).toEqual({ path: `${KB}/Nodes/group/platform-team`, deleted: true, note: GROUPS_NOTE });
      const snapshot = await rolesGroups.current();
      expect(snapshot.groups.map((g) => g.name)).toEqual(['Design']);
      expect(snapshot.roles[1].groups).toEqual([]);
      expect((await refusal(call('delete_file', { path: `${KB}/Nodes/role/usage-manager` }))).message).toBe('Roles cannot be deleted.');
    });

    it('makes a group read-only once groups come from the directory', async () => {
      await rolesGroups.edit(ADA, (d) => {
        d.groups.push({ name: 'Staff', members: ['sy@x.io'], synced: true });
        d.groupsSource = 'directory';
      });
      expect(await call('read_file', { path: `${KB}/Nodes/group/staff` })).toMatchObject({ content: 'name: Staff\nmembers:\n  - sy@x.io\n' });
      const err = await refusal(call('write_file', { path: `${KB}/Nodes/group/staff`, content: 'name: Staff\nmembers: []\n', mode: 'overwrite' }));
      expect(err).toMatchObject({ status: 409 });
      expect(err.message).toMatch(/synced from your identity provider/);
    });

    it('refuses every other tool with one sentence: a node is not moved, copied or uploaded', async () => {
      for (const [tool, args] of [
        ['move_file', { src: DESIGN, dest: `${KB}/Nodes/group/studio` }],
        ['copy_file', { src: `${KB}/Page.md`, dest: DESIGN }],
        ['write_files', { files: [{ path: DESIGN, content: 'x' }] }],
        ['mkdir', { path: `${KB}/Nodes/ticket` }],
        ['unzip', { path: `${KB}/a.zip`, destination: `${KB}/Nodes` }],
        ['write_file', { path: `${KB}/Nodes/group`, content: 'x' }],
      ] as const) {
        const err = await refusal(call(tool, args));
        expect(err, tool).toMatchObject({ status: 400 });
        expect(err.message, tool).toMatch(/is a node outside a space, not a file of a branch/);
      }
    });
  });
});
