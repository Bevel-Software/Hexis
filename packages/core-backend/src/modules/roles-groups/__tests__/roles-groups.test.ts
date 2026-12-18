import { describe, expect, it } from 'vitest';
import { MemorySignalHub } from '../../../__tests__/memory-signal-hub.js';
import { seededRolesGroups } from '../../../__tests__/roles-groups.js';
import {
  MemoryRolesGroupsStore,
  RolesGroups,
  RolesGroupsRefusedError,
  activeGroups,
  emitGroupContent,
  emitRoleContent,
  idFromName,
  parseGroupContent,
  parseRoleContent,
} from '../index.js';

const ACTOR = { id: 'user-1' };

describe('the content of a role and of a group', () => {
  it('reads back what it wrote', () => {
    const role = { name: 'Usage Manager', members: ['ada@x.io', 'bo@x.io'], groups: ['gtm team'] };
    expect(emitRoleContent(role)).toBe('name: Usage Manager\nmembers:\n  - ada@x.io\n  - bo@x.io\n  - group:gtm team\n');
    expect(parseRoleContent(emitRoleContent(role))).toEqual({ ok: true, value: role });
    const group = { name: 'Engineering', members: [] as string[] };
    expect(emitGroupContent(group)).toBe('name: Engineering\nmembers: []\n');
    expect(parseGroupContent(emitGroupContent(group))).toEqual({ ok: true, value: group });
  });

  it('canonicalises members and keeps each once', () => {
    const parsed = parseRoleContent('name: Admin\nmembers:\n  - Ada@X.io\n  - ada@x.io\n  - group:GTM  Team\n  - group:gtm team\n');
    expect(parsed).toEqual({ ok: true, value: { name: 'Admin', members: ['ada@x.io'], groups: ['gtm team'] } });
  });

  it('refuses a role that is not well formed, saying what is wrong', () => {
    for (const [text, problem] of [
      ['members:\n  - ada@x.io\n', /needs a "name"/],
      ['name: Admin\nmembers:\n  - not-an-email\n', /not an email address/],
      ['name: Admin\nmembers:\n  - group:\n', /names no group/],
      ['name: Admin\nmembers: ada@x.io\n', /must be a list/],
      ['name: Admin\nowners:\n  - ada@x.io\n', /"owners" is not part of a role/],
      ['- ada@x.io\n', /list item/],
    ] as const) {
      const parsed = parseRoleContent(text);
      expect(parsed.ok, text).toBe(false);
      if (!parsed.ok) expect(parsed.errors.join(' '), text).toMatch(problem);
    }
  });

  it('refuses a group that holds anything but emails', () => {
    const parsed = parseGroupContent('name: Engineering\nmembers:\n  - group:lee@x.io\n  - nobody\n');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors).toHaveLength(2);
  });
});

describe('the id of a role or a group', () => {
  it('is made from the name', () => {
    expect(idFromName('Usage Manager', 'role')).toBe('usage-manager');
    expect(idFromName('  GTM / Sales & Ops ', 'group')).toBe('gtm-sales-ops');
    expect(idFromName('Büro', 'group')).toBe('büro');
    expect(idFromName('!!!', 'group')).toBe('group');
  });
});

describe('RolesGroups', () => {
  it('answers the roles and groups it was given, with ids made from their names', async () => {
    const { rolesGroups } = await seededRolesGroups({
      roles: { Admin: ['ada@x.io'], 'Usage Manager': ['bo@x.io', 'group:engineering'] },
      groups: { Engineering: ['cy@x.io'] },
    });
    const snapshot = await rolesGroups.current();
    expect(snapshot.roles).toEqual([
      { id: 'admin', name: 'Admin', members: ['ada@x.io'], groups: [] },
      { id: 'usage-manager', name: 'Usage Manager', members: ['bo@x.io'], groups: ['engineering'] },
    ]);
    expect(snapshot.groups).toEqual([{ id: 'engineering', name: 'Engineering', members: ['cy@x.io'], synced: false }]);
    expect(snapshot.groupsSource).toBe('manual');
  });

  it('numbers an id that is taken: a role and a group of one name have two addresses', async () => {
    const { rolesGroups } = await seededRolesGroups({ roles: { Admin: ['ada@x.io'], Sales: [] }, groups: { Sales: [] } });
    const snapshot = await rolesGroups.current();
    expect(snapshot.roles.map((r) => r.id)).toEqual(['admin', 'sales']);
    expect(snapshot.groups.map((g) => g.id)).toEqual(['sales-2']);
  });

  it('saves only what an edit changed, keeps a version of it, and changes the stamp', async () => {
    const { rolesGroups, store } = await seededRolesGroups({ roles: { Admin: ['ada@x.io'], Sales: ['bo@x.io'] } });
    const before = await rolesGroups.current();
    const edited = await rolesGroups.edit(ACTOR, (draft) => {
      draft.roles.find((r) => r.name === 'Sales')!.members.push('Cy@X.io');
    });
    expect(edited.changed).toBe(true);
    const after = await rolesGroups.current();
    expect(after.stamp).not.toBe(before.stamp);
    expect(after.roles.find((r) => r.name === 'Sales')!.members).toEqual(['bo@x.io', 'cy@x.io']);
    expect(store.versionsOf('role', 'sales').map((v) => [v.version, v.savedBy, v.deleted])).toEqual([
      [1, null, false],
      [2, 'user-1', false],
    ]);
    expect(store.versionsOf('role', 'admin')).toHaveLength(1);
  });

  it('saves nothing, and says so, when an edit changes nothing', async () => {
    const { rolesGroups, store } = await seededRolesGroups({ roles: { Admin: ['ada@x.io'] } });
    const before = await rolesGroups.current();
    const edited = await rolesGroups.edit(ACTOR, (draft) => {
      draft.roles[0].members = ['ADA@x.io'];
    });
    expect(edited.changed).toBe(false);
    expect((await rolesGroups.current()).stamp).toBe(before.stamp);
    expect(store.versionsOf('role', 'admin')).toHaveLength(1);
  });

  it('saves nothing when the edit throws', async () => {
    const { rolesGroups } = await seededRolesGroups({ roles: { Admin: ['ada@x.io'] } });
    await expect(
      rolesGroups.edit(ACTOR, (draft) => {
        draft.roles[0].members.push('bo@x.io');
        throw new Error('refused');
      }),
    ).rejects.toThrow('refused');
    expect((await rolesGroups.current()).roles[0].members).toEqual(['ada@x.io']);
  });

  it('keeps a removed group as a version marked deleted', async () => {
    const { rolesGroups, store } = await seededRolesGroups({ roles: { Admin: ['ada@x.io'] }, groups: { Engineering: ['cy@x.io'] } });
    await rolesGroups.edit(ACTOR, (draft) => {
      draft.groups = [];
    });
    expect((await rolesGroups.current()).groups).toEqual([]);
    expect(store.versionsOf('group', 'engineering').map((v) => v.deleted)).toEqual([false, true]);
  });

  describe('refuses a set that may not be saved', () => {
    const refused = async (seed: Parameters<typeof seededRolesGroups>[0], change: Parameters<RolesGroups['edit']>[1]) => {
      const { rolesGroups } = await seededRolesGroups(seed);
      const before = await rolesGroups.current();
      const err = await rolesGroups.edit(ACTOR, change).then(
        () => null,
        (e: unknown) => e,
      );
      expect((await rolesGroups.current()).stamp).toBe(before.stamp);
      expect(err).toBeInstanceOf(RolesGroupsRefusedError);
      return (err as RolesGroupsRefusedError).problems.join(' ');
    };
    const base = { roles: { Admin: ['ada@x.io'], Sales: ['bo@x.io'] }, groups: { Engineering: ['cy@x.io'] } };

    it('an Admin role left with no direct member, even with a group', async () => {
      expect(
        await refused(base, (draft) => {
          draft.roles[0].members = [];
          draft.roles[0].groups = ['engineering'];
        }),
      ).toMatch(/Admin role must keep at least one direct email member/);
    });

    it('the Admin role removed', async () => {
      expect(await refused(base, (draft) => void draft.roles.shift())).toMatch(/Admin role cannot be removed/);
    });

    it('a member that is no email, in a role or in a group', async () => {
      expect(await refused(base, (draft) => void draft.roles[1].members.push('nobody'))).toMatch(/"nobody" is not an email address/);
      expect(await refused(base, (draft) => void draft.groups[0].members.push('group:lee@x.io'))).toMatch(/groups cannot contain other groups/);
    });

    it('a second role or group of one name, compared without case', async () => {
      expect(await refused(base, (draft) => void draft.roles.push({ name: 'SALES', members: [], groups: [] }))).toMatch(/already a role named "Sales"/);
      expect(await refused(base, (draft) => void draft.groups.push({ name: 'engineering', members: [], synced: false }))).toMatch(
        /already a group named "Engineering"/,
      );
    });

    it('a name no role or group may have', async () => {
      expect(await refused(base, (draft) => void draft.roles.push({ name: 'everyone', members: [], groups: [] }))).toMatch(/special meaning/);
      expect(await refused(base, (draft) => void draft.roles.push({ name: 'role/x', members: [], groups: [] }))).toMatch(/cannot start with 'role\/'/);
      expect(await refused(base, (draft) => void draft.roles.push({ name: 'Dev #ops', members: [], groups: [] }))).toMatch(/cannot be saved as written/);
      expect(await refused(base, (draft) => void draft.groups.push({ name: 'a: b', members: [], synced: false }))).toMatch(/contains ':'/);
      expect(await refused(base, (draft) => void draft.groups.push({ name: 'Agents', members: [], synced: false }))).toMatch(/reserved name/);
    });
  });

  it('lets a manual and a synced group share a name, and counts the ones of the active source', async () => {
    const { rolesGroups } = await seededRolesGroups({
      roles: { Admin: ['ada@x.io'] },
      groups: { Engineering: ['manual@x.io'] },
      syncedGroups: { Engineering: ['synced@x.io'] },
      groupsSource: 'manual',
    });
    expect(activeGroups(await rolesGroups.current()).map((g) => g.members)).toEqual([['manual@x.io']]);
    await rolesGroups.edit(ACTOR, (draft) => {
      draft.groupsSource = 'directory';
    });
    expect(activeGroups(await rolesGroups.current()).map((g) => g.members)).toEqual([['synced@x.io']]);
  });

  it('does not refuse an unrelated edit because a node was broken by hand', async () => {
    const store = new MemoryRolesGroupsStore();
    const rolesGroups = new RolesGroups(store);
    await store.change(
      async () => ({
        change: {
          writes: [
            { op: 'create', kind: 'role', name: 'Admin', content: 'name: Admin\nmembers:\n  - ada@x.io\n', synced: false },
            { op: 'create', kind: 'role', name: 'Broken', content: 'this is not a role', synced: false },
          ],
        },
        value: null,
      }),
      { id: null },
    );
    // The broken role is known, and holds nobody.
    expect((await rolesGroups.current()).roles[1]).toEqual({ id: 'broken', name: 'Broken', members: [], groups: [] });
    const edited = await rolesGroups.edit(ACTOR, (draft) => void draft.roles[0].members.push('bo@x.io'));
    expect(edited.changed).toBe(true);
    expect((await store.load()).principals[1].content).toBe('this is not a role');
  });

  it('drops its copy on every server-worker when one of them saves', async () => {
    const hub = new MemorySignalHub();
    const store = new MemoryRolesGroupsStore();
    const one = new RolesGroups(store, hub.join());
    const two = new RolesGroups(store, hub.join());
    await one.edit({ id: null }, (draft) => void draft.roles.push({ name: 'Admin', members: ['ada@x.io'], groups: [] }));
    expect((await two.current()).roles[0].members).toEqual(['ada@x.io']);
    let told = 0;
    one.onChanged(() => told++);
    await one.edit(ACTOR, (draft) => void draft.roles[0].members.push('bo@x.io'));
    await hub.settled();
    expect((await two.current()).roles[0].members).toEqual(['ada@x.io', 'bo@x.io']);
    expect(told).toBe(1);
  });
});
