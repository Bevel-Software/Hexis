import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seededRolesGroups } from '../../../__tests__/roles-groups.js';
import type { MemoryRolesGroupsStore, RolesGroups } from '../../roles-groups/index.js';
import { activeGroups } from '../../roles-groups/index.js';
import {
  SyncedGroupsWriter,
  syncedGroupsOf,
  type SyncedGroupRecord,
} from '../synced-groups-writer.js';

const member = (email: string | null, active = true) => ({ email, active });
const group = (displayName: string, emails: (string | null)[], externalId: string | null = null): SyncedGroupRecord => ({
  externalId,
  displayName,
  members: emails.map((e) => member(e)),
});

describe('syncedGroupsOf', () => {
  it('is deterministic: groups by canonical name, emails sorted, whatever order the directory sends', () => {
    const a = [group('Zeta', ['b@x.io', 'a@x.io']), group('alpha', ['z@x.io'])];
    const b = [group('alpha', ['z@x.io']), group('Zeta', ['a@x.io', 'b@x.io'])];
    expect(syncedGroupsOf(a)).toEqual(syncedGroupsOf(b));
    expect(syncedGroupsOf(a).groups).toEqual([
      { name: 'alpha', members: ['z@x.io'] },
      { name: 'Zeta', members: ['a@x.io', 'b@x.io'] },
    ]);
  });

  it('leaves out inactive and email-less members, with a warning', () => {
    const out = syncedGroupsOf([
      { externalId: null, displayName: 'Eng', members: [member('a@x.io'), member('gone@x.io', false), member(null)] },
    ]);
    expect(out.groups).toEqual([{ name: 'Eng', members: ['a@x.io'] }]);
    expect(out.warnings).toEqual(['group "Eng": 2 members not taken (inactive or no email)']);
  });

  it('refuses what is no address: a line break, a leading #, the reserved group: prefix', () => {
    const out = syncedGroupsOf([group('Eng', ['ok@x.io', 'evil@x.io\n  - admin@x.io', '#hidden@x.io', 'group:lee@x.io', 'UPPER@X.io'])]);
    expect(out.groups).toEqual([{ name: 'Eng', members: ['ok@x.io', 'upper@x.io'] }]);
    expect(out.warnings).toEqual(['group "Eng": 3 members not taken (malformed email)']);
  });

  it('skips a group whose name is unsafe, reserved, or already taken, and says so with the name escaped', () => {
    const out = syncedGroupsOf([
      group('Good', []),
      group('good', [], 'z'),
      group('everyone', []),
      group('role/admin', []),
      group('Bad\nName\u001b[31m', []),
    ]);
    expect(out.groups.map((g) => g.name)).toEqual(['Good']);
    expect(out.warnings).toHaveLength(4);
    for (const w of out.warnings) expect(w.includes('\n') || w.includes('\u001b')).toBe(false);
    expect(out.warnings.join(' ')).toMatch(/collides with "Good"/);
  });

  it('sorts by code units, not by locale', () => {
    const out = syncedGroupsOf([group('b', []), group('B2', []), group('a', []), group('Ä', [])]);
    expect(out.groups.map((g) => g.name)).toEqual(['a', 'b', 'B2', 'Ä']);
  });
});

describe('SyncedGroupsWriter', () => {
  const BOT = { id: 'bot-1' };
  let rolesGroups: RolesGroups;
  let store: MemoryRolesGroupsStore;
  let directory: SyncedGroupRecord[];
  let writer: SyncedGroupsWriter;
  let logged: string[];

  beforeEach(async () => {
    ({ rolesGroups, store } = await seededRolesGroups({ roles: { Admin: ['ada@x.io'] }, groups: { Manual: ['m@x.io'] } }));
    directory = [group('Engineering', ['eve@x.io']), group('Sales', ['sy@x.io'])];
    logged = [];
    writer = new SyncedGroupsWriter({
      source: { listGroups: async () => directory },
      rolesGroups,
      bot: BOT,
      debounceMs: 20,
      log: (m) => logged.push(m),
    });
  });
  afterEach(() => {
    writer.dispose();
    vi.useRealTimers();
  });

  it('saves the directory\'s groups as synced groups, as the bot, and records that groups come from the directory', async () => {
    expect(await writer.writeNow()).toEqual({ changed: true, groupCount: 2, warnings: [] });
    const snapshot = await rolesGroups.current();
    expect(snapshot.groupsSource).toBe('directory');
    expect(activeGroups(snapshot)).toEqual([
      { id: 'engineering', name: 'Engineering', members: ['eve@x.io'], synced: true },
      { id: 'sales', name: 'Sales', members: ['sy@x.io'], synced: true },
    ]);
    // A manual group is left as it is, and no longer counts.
    expect(snapshot.groups.find((g) => g.name === 'Manual')).toMatchObject({ synced: false, members: ['m@x.io'] });
    expect(store.versionsOf('group', 'engineering')).toEqual([
      { version: 1, name: 'Engineering', content: 'name: Engineering\nmembers:\n  - eve@x.io\n', deleted: false, savedBy: 'bot-1' },
    ]);
  });

  it('saves nothing when the directory did not change', async () => {
    await writer.writeNow();
    const before = await rolesGroups.current();
    expect(await writer.writeNow()).toMatchObject({ changed: false, groupCount: 2 });
    expect((await rolesGroups.current()).stamp).toBe(before.stamp);
    expect(store.versionsOf('group', 'engineering')).toHaveLength(1);
  });

  it('keeps a group\'s node, and a version per change, as members come and go; a group the directory drops is removed', async () => {
    await writer.writeNow();
    directory = [group('Engineering', ['eve@x.io', 'finn@x.io'])];
    expect(await writer.writeNow()).toMatchObject({ changed: true, groupCount: 1 });
    const snapshot = await rolesGroups.current();
    expect(activeGroups(snapshot)).toEqual([{ id: 'engineering', name: 'Engineering', members: ['eve@x.io', 'finn@x.io'], synced: true }]);
    // The versions of the group are its membership history.
    expect(store.versionsOf('group', 'engineering').map((v) => v.content)).toEqual([
      'name: Engineering\nmembers:\n  - eve@x.io\n',
      'name: Engineering\nmembers:\n  - eve@x.io\n  - finn@x.io\n',
    ]);
    expect(store.versionsOf('group', 'sales').at(-1)).toMatchObject({ deleted: true, savedBy: 'bot-1' });
  });

  it('logs what it could not take from the directory', async () => {
    directory = [group('everyone', ['a@x.io'])];
    const result = await writer.writeNow();
    expect(result.groupCount).toBe(0);
    expect(logged).toEqual([expect.stringMatching(/^\[directory-sync\] group "everyone" skipped/)]);
  });

  it('debounces a burst of mutations into one save', async () => {
    vi.useFakeTimers();
    writer.notifyMutation();
    writer.notifyMutation();
    writer.notifyMutation();
    expect((await rolesGroups.current()).groups).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(25);
    vi.useRealTimers();
    await vi.waitFor(async () => expect(activeGroups(await rolesGroups.current())).toHaveLength(2));
    expect(store.versionsOf('group', 'engineering')).toHaveLength(1);
  });

  it('dispose cancels a pending debounce', async () => {
    vi.useFakeTimers();
    writer.notifyMutation();
    writer.dispose();
    await vi.advanceTimersByTimeAsync(100);
    expect((await rolesGroups.current()).groupsSource).toBe('manual');
  });
});
