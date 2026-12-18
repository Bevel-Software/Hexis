import { describe, it, expect, beforeEach } from 'vitest';
import { AccessControlService } from '../access-control.service.js';
import { AccessMutationService, AccessMutationError } from '../access-mutation.service.js';
import { AccessRequestsService } from '../access-requests.service.js';
import { CreatorAccessService } from '../creator-access.js';
import { UserAccessRemovalService } from '../user-access-removal.service.js';
import { importAccessRules, rulesOfFile } from '../access-import.js';
import {
  MemoryAccessRules,
  type AccessRequestRecord,
  type IAccessRequestStore,
  type NewAccessRequest,
} from '../../access-index/index.js';
import type { SpaceView } from '../../spaces/index.js';
import { repositoryKeyOfWorkspaceId } from '../../../shared/workspace-id.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import type { RolesGroups } from '../../roles-groups/index.js';

/**
 * The access rules as rows: what the service answers from them, what the
 * Share dialog's writes do to them, and what the importer brings in. The
 * rules are kept in memory; the services are the real ones.
 */

const WS = 'main';
const SPACE = 'space-knowledge';
const ADMIN = 'admin@acme.test';
const ANA = 'ana@acme.test';
const BEN = 'ben@acme.test';

const space: SpaceView = {
  id: SPACE,
  app: 'knowledge',
  name: 'Knowledge',
  kind: 'space',
  repositoryKey: repositoryKeyOfWorkspaceId(WS),
  folder: 'Knowledge',
  formerNames: [],
} as SpaceView;

class MemoryRequests implements IAccessRequestStore {
  rows: AccessRequestRecord[] = [];
  async open(request: NewAccessRequest): Promise<AccessRequestRecord> {
    const held = this.rows.find(
      (r) => r.status === 'pending' && r.requesterEmail === request.requesterEmail && r.nodeId === request.nodeId && r.verb === request.verb,
    );
    if (held) return held;
    const made: AccessRequestRecord = {
      id: `request-${this.rows.length + 1}`,
      requesterEmail: request.requesterEmail,
      requesterName: request.requesterName,
      nodeId: request.nodeId,
      verb: request.verb,
      note: request.note?.trim() || null,
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      createdAt: new Date(),
    };
    this.rows.push(made);
    return made;
  }
  async byId(id: string) {
    return this.rows.find((r) => r.id === id) ?? null;
  }
  async ofRequester(email: string, nodeId: string) {
    return this.rows.filter((r) => r.requesterEmail === email && r.nodeId === nodeId).reverse();
  }
  async pendingOf(email: string) {
    return this.rows.filter((r) => r.requesterEmail === email && r.status === 'pending');
  }
  async pendingOn(nodeId: string) {
    return this.rows.filter((r) => r.nodeId === nodeId && r.status === 'pending');
  }
  async decide(id: string, status: 'approved' | 'declined', by: string | null) {
    const at = this.rows.findIndex((r) => r.id === id && r.status === 'pending');
    if (at === -1) return false;
    this.rows[at] = { ...this.rows[at]!, status, decidedBy: by, decidedAt: new Date() };
    return true;
  }
  async eraseRequester(email: string) {
    this.rows = this.rows.filter((r) => r.requesterEmail !== email);
  }
}

interface World {
  rolesGroups: RolesGroups;
  rules: MemoryAccessRules;
  access: AccessControlService;
  mutation: AccessMutationService;
}

async function world(files: Record<string, string>, extraNodes: string[] = []): Promise<World> {
  const rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN] }, groups: { Sales: [ANA] } });
  const rules = new MemoryAccessRules(rolesGroups);
  rules.addSpace(SPACE, 'Knowledge');
  const folders = new Set<string>();
  for (const file of [...Object.keys(files), ...extraNodes]) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
  }
  for (const folder of folders) rules.putNode(SPACE, folder, 'folder');
  for (const file of [...Object.keys(files), ...extraNodes]) rules.putNode(SPACE, file, 'file');
  await importAccessRules(rules, await rolesGroups.current(), {
    spaceId: SPACE,
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
  });
  const spaces = () => [space];
  const access = new AccessControlService({ rules, principals: rolesGroups, spaces });
  const mutation = new AccessMutationService({ rules, accessControl: access, spaces, principals: rolesGroups });
  return { rolesGroups, rules, access, mutation };
}

const rulesOf = (body: string) => `---\n---\n${body}\n`;
const by = { userId: 'user-1' };

describe('the access service on rows', () => {
  let w: World;
  beforeEach(async () => {
    w = await world(
      {
        'access.md': rulesOf('read:\n  - group/Sales\nwrite:\n  - Admin'),
        'Finance/access.md': rulesOf('read:\n  - deny group/Sales\n  - Ben <ben@acme.test>'),
        'Finance/Budget.md': '---\nread:\n  - deny Ben <ben@acme.test>\n---\nbody',
      },
      ['Notes.md', 'Finance/Plan.md'],
    );
  });

  it('judges a path of the repository by the rules of the space that holds it', async () => {
    expect(await w.access.canRead(WS, ANA, 'Knowledge/Notes.md')).toBe(true);
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Notes.md')).toBe(false);
    expect(await w.access.canWrite(WS, ANA, 'Knowledge/Notes.md')).toBe(false);
  });

  it('lets the nearer folder decide, and a file its own rules', async () => {
    expect(await w.access.canRead(WS, ANA, 'Knowledge/Finance/Plan.md')).toBe(false);
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Finance/Plan.md')).toBe(true);
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Finance/Budget.md')).toBe(false);
  });

  it('answers the same whatever branch the workspace is', async () => {
    expect(await w.access.canRead('ana%2Fdraft', ANA, 'Knowledge/Notes.md')).toBe(true);
    expect(await w.access.canRead('ana%2Fdraft', ANA, 'Knowledge/Finance/Plan.md')).toBe(false);
  });

  it('judges a path only a draft has by the nearest folder above it', async () => {
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Finance/New/Draft.md')).toBe(true);
    expect(await w.access.canRead(WS, ANA, 'Knowledge/Finance/New/Draft.md')).toBe(false);
  });

  it('keeps the Admin floor at the top of a space', async () => {
    expect(await w.access.canWrite(WS, ADMIN, 'Knowledge/Notes.md')).toBe(true);
    expect(await w.access.canRead(WS, ADMIN, 'Knowledge/Notes.md')).toBe(true);
    expect(await w.access.canOwner(WS, ADMIN, 'Knowledge/Notes.md')).toBe(false);
  });

  it('shows a folder above a space to whoever can read the space, and nothing else outside a space', async () => {
    expect(await w.access.canRead(WS, ANA, '')).toBe(true);
    expect(await w.access.canRead(WS, BEN, '')).toBe(false);
    expect(await w.access.canRead(WS, ANA, 'Elsewhere/file.md')).toBe(false);
    expect(await w.access.canWrite(WS, ANA, 'Elsewhere/file.md')).toBe(false);
    expect(await w.access.canRead(WS, ADMIN, 'Elsewhere/file.md')).toBe(true);
    expect(await w.access.canWrite(WS, ADMIN, 'Elsewhere/file.md')).toBe(true);
  });

  it('names where a grant comes from by the folder, from the repository root', async () => {
    const sources = await w.access.grantSources(WS, 'file', 'Knowledge/Notes.md', { kind: 'role', role: 'group/Sales' });
    expect(sources.read).toEqual([{ kind: 'ancestor', path: 'Knowledge' }]);
  });

  it('answers the rules of a kind of node, with the Admin floor and default deny', async () => {
    expect(await w.access.canOnKind(ADMIN, 'role', 'write')).toBe(true);
    expect(await w.access.canOnKind(ANA, 'role', 'read')).toBe(false);
    await w.rules.write(by, (writer) =>
      writer.edit({ target: { kind: 'role' }, principal: { kind: 'group', name: 'Sales' }, next: () => [{ verb: 'read', deny: false }], action: 'grant' }),
    );
    w.access.rulesChanged([]);
    expect(await w.access.canOnKind(ANA, 'role', 'read')).toBe(true);
    expect(await w.access.canOnKind(ANA, 'group', 'read')).toBe(false);
  });

  it('keeps a rule on its group when the group is renamed', async () => {
    await w.rolesGroups.edit({ id: null }, (draft) => {
      draft.groups.find((g) => g.name === 'Sales')!.name = 'Revenue';
    });
    expect(await w.access.canRead(WS, ANA, 'Knowledge/Notes.md')).toBe(true);
    expect((await w.rules.ruleCounts()).find((c) => c.kind === 'group')).toMatchObject({ name: 'Revenue' });
  });
});

describe('the Share dialog\'s writes', () => {
  let w: World;
  beforeEach(async () => {
    w = await world({ 'access.md': rulesOf('read:\n  - group/Sales\nwrite:\n  - Admin') }, ['Notes.md', 'Deals/Acme.md']);
  });

  it('grants a verb at once, and records the change', async () => {
    const done = await w.mutation.grant(WS, 'folder', 'Knowledge/Deals', 'write', { kind: 'user', email: BEN, displayName: 'Ben' }, by);
    expect(done.changed).toBe(true);
    expect(await w.access.canWrite(WS, BEN, 'Knowledge/Deals/Acme.md')).toBe(true);
    expect(await w.access.canWrite(WS, BEN, 'Knowledge/Notes.md')).toBe(false);
    const [change] = await w.rules.changes({ nodeId: done.nodeId, limit: 10 });
    expect(change).toMatchObject({ action: 'grant', verb: 'write', actorUserId: 'user-1', before: [], after: ['write'], principalEmail: BEN });
  });

  it('grants nothing twice', async () => {
    const principal = { kind: 'user' as const, email: BEN, displayName: 'Ben' };
    await w.mutation.grant(WS, 'file', 'Knowledge/Notes.md', 'read', principal, by);
    expect((await w.mutation.grant(WS, 'file', 'Knowledge/Notes.md', 'read', principal, by)).changed).toBe(false);
  });

  it('refuses a rule on something the main branch does not hold', async () => {
    await expect(
      w.mutation.grant(WS, 'file', 'Knowledge/OnlyInADraft.md', 'read', { kind: 'user', email: BEN, displayName: 'Ben' }, by),
    ).rejects.toMatchObject({ status: 409, payload: { kind: 'publish-first' } });
  });

  it('refuses a role, group or plugin that does not exist', async () => {
    await expect(w.mutation.grant(WS, 'folder', 'Knowledge/Deals', 'read', { kind: 'role', role: 'group/Nobody' }, by)).rejects.toBeInstanceOf(
      AccessMutationError,
    );
  });

  it('revokes what a principal holds on the target, one verb or all', async () => {
    const principal = { kind: 'user' as const, email: BEN, displayName: 'Ben' };
    await w.mutation.grant(WS, 'folder', 'Knowledge/Deals', 'read', principal, by);
    await w.mutation.grant(WS, 'folder', 'Knowledge/Deals', 'write', principal, by);
    await w.mutation.revoke(WS, 'folder', 'Knowledge/Deals', principal, by, 'write');
    expect(await w.access.canWrite(WS, BEN, 'Knowledge/Deals/Acme.md')).toBe(false);
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Deals/Acme.md')).toBe(true);
    await w.mutation.revoke(WS, 'folder', 'Knowledge/Deals', principal, by);
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Deals/Acme.md')).toBe(false);
  });

  it('never takes Admin\'s write away at the top of a space', async () => {
    await expect(w.mutation.revoke(WS, 'folder', 'Knowledge', { kind: 'role', role: 'role/Admin' }, by, 'write')).rejects.toMatchObject({
      payload: { kind: 'admin-root-write' },
    });
    await expect(w.mutation.denyHere(WS, 'folder', 'Knowledge', { kind: 'role', role: 'role/Admin' }, by)).rejects.toMatchObject({
      payload: { kind: 'admin-root-write' },
    });
  });

  it('restricts just one folder for a group that reads from above', async () => {
    await w.mutation.denyHere(WS, 'folder', 'Knowledge/Deals', { kind: 'role', role: 'group/Sales' }, by, 'read');
    expect(await w.access.canRead(WS, ANA, 'Knowledge/Deals/Acme.md')).toBe(false);
    expect(await w.access.canRead(WS, ANA, 'Knowledge/Notes.md')).toBe(true);
    const denied = await w.access.locallyDeniedPrincipals(WS, 'folder', 'Knowledge/Deals');
    expect(denied.principals).toEqual([{ name: 'Sales', kind: 'group' }]);
  });

  it('puts the rules back when a restriction would have no effect', async () => {
    // Ana reads through her group, so a restriction of her alone on read holds. One on a person who is an owner here does not.
    const ben = { kind: 'user' as const, email: BEN, displayName: 'Ben' };
    await w.mutation.grant(WS, 'folder', 'Knowledge', 'read', { kind: 'role', role: 'everyone' }, by);
    await w.mutation.grant(WS, 'folder', 'Knowledge/Deals', 'read', { kind: 'role', role: 'everyone' }, by);
    // `everyone` is not a person's own rule: a person denied by address loses it.
    await w.mutation.denyHere(WS, 'folder', 'Knowledge/Deals', ben, by, 'read');
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Deals/Acme.md')).toBe(false);
    // Admin keeps write at the top through the floor, so the restriction is refused outright.
    await expect(
      w.mutation.denyHere(WS, 'folder', 'Knowledge', { kind: 'user', email: ADMIN, displayName: 'Admin' }, by, 'write'),
    ).rejects.toMatchObject({ payload: { kind: 'admin-root-write' } });
  });
});

describe('requests for access', () => {
  it('writes the rule when a request is approved, and nothing when it is declined', async () => {
    const w = await world({ 'access.md': rulesOf('read:\n  - everyone\nwrite:\n  - Admin') }, ['Deals/Acme.md']);
    const requests = new AccessRequestsService({ store: new MemoryRequests(), rules: w.rules, accessControl: w.access, spaces: () => [space] });
    const ben = { id: 'user-ben', email: BEN, name: 'Ben' };
    const admin = { id: 'user-admin', email: ADMIN, name: 'Admin' };

    const first = await requests.open({ user: ben as never, workspaceId: WS, path: 'Knowledge/Deals', verb: 'write', note: 'for the Acme deal' });
    expect((await requests.open({ user: ben as never, workspaceId: WS, path: 'Knowledge/Deals', verb: 'write' })).id).toBe(first.id);
    expect(await requests.status(ben as never, WS, 'Knowledge/Deals')).toMatchObject({ state: 'pending', verb: 'write' });
    expect(await requests.mayAnswer(WS, BEN, 'Knowledge/Deals')).toBe(false);
    expect(await requests.list(WS, 'Knowledge/Deals')).toMatchObject([{ id: first.id, requesterEmail: BEN, note: 'for the Acme deal' }]);

    expect(await requests.decide(admin as never, WS, 'Knowledge/Deals', first.id, 'declined')).toBe(true);
    expect(await w.access.canWrite(WS, BEN, 'Knowledge/Deals/Acme.md')).toBe(false);
    expect(await requests.status(ben as never, WS, 'Knowledge/Deals')).toMatchObject({ state: 'not-accepted' });

    const second = await requests.open({ user: ben as never, workspaceId: WS, path: 'Knowledge/Deals', verb: 'write' });
    expect(await requests.decide(admin as never, WS, 'Knowledge/Deals', second.id, 'approved')).toBe(true);
    expect(await w.access.canWrite(WS, BEN, 'Knowledge/Deals/Acme.md')).toBe(true);
    expect(await requests.decide(admin as never, WS, 'Knowledge/Deals', second.id, 'approved')).toBe(false);
    expect(await requests.status(ben as never, WS, 'Knowledge/Deals')).toEqual({ state: 'none' });
  });
});

describe('the creator of a new folder at the top of a space', () => {
  it('gets a read rule on it when they cannot read the top, also from a draft', async () => {
    const w = await world({ 'access.md': rulesOf('write:\n  - Admin') }, ['Notes.md']);
    const creator = new CreatorAccessService(w.rules, w.access, () => [space], 'knowledge-base', async () => false);
    await creator.grantForCreate('ben%2Fdraft', { id: 'user-ben', name: 'Ben', email: BEN }, 'knowledge-base/Knowledge/Mine/First.md', 'file');
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Mine/First.md')).toBe(true);
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Notes.md')).toBe(false);
    expect(await w.access.canRead(WS, ANA, 'Knowledge/Mine/First.md')).toBe(false);
  });

  it('gets nothing for a file at the top, or in a folder that is there', async () => {
    const w = await world({ 'access.md': rulesOf('write:\n  - Admin') }, ['Shared/Notes.md']);
    const creator = new CreatorAccessService(w.rules, w.access, () => [space], 'knowledge-base', async () => false);
    await creator.grantForCreate(WS, { name: 'Ben', email: BEN }, 'knowledge-base/Knowledge/Loose.md', 'file');
    await creator.grantForCreate(WS, { name: 'Ben', email: BEN }, 'knowledge-base/Knowledge/Shared/More.md', 'file');
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Loose.md')).toBe(false);
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Shared/More.md')).toBe(false);
  });
});

describe('removing an erased person from the rules', () => {
  it('takes their rules and memberships away, and records it without the address', async () => {
    const w = await world({ 'access.md': rulesOf('read:\n  - Ana <ana@acme.test>\n  - Ben <ben@acme.test>') }, ['Notes.md']);
    const removal = new UserAccessRemovalService(w.rolesGroups, w.rules, w.access, () => [space], [ADMIN]);
    expect(await removal.report(ANA)).toMatchObject({ groups: 1, accessRules: 1, removable: true, files: expect.arrayContaining(['Knowledge']) });
    const done = await removal.remove({ id: 'user-admin', email: ADMIN, name: 'Admin' } as never, ANA, 'erased-1');
    expect(done.stillNamedIn).toEqual([]);
    expect(await w.access.canRead(WS, ANA, 'Knowledge/Notes.md')).toBe(false);
    expect(await w.access.canRead(WS, BEN, 'Knowledge/Notes.md')).toBe(true);
    const erase = (await w.rules.changes({ limit: 50 })).find((c) => c.action === 'erase');
    expect(erase).toMatchObject({ principalEmail: null });
    await expect(removal.assertRemovable(ADMIN)).rejects.toMatchObject({ status: 409 });
  });
});

describe('bringing rules in from files', () => {
  it('leaves out a rule that names nothing known, and says so', async () => {
    const rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN] } });
    const rules = new MemoryAccessRules(rolesGroups);
    rules.addSpace(SPACE, 'Knowledge');
    const outcome = await importAccessRules(rules, await rolesGroups.current(), {
      spaceId: SPACE,
      files: [{ path: 'access.md', text: rulesOf('read:\n  - group/Gone\n  - Admin') }],
    });
    expect(outcome.rules).toBe(1);
    expect(outcome.skipped.join(' ')).toContain('Gone');
  });

  it('starts the nodes of roles and groups readable by whoever the root rules let read, once', async () => {
    const rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN] }, groups: { Sales: [ANA], Legal: [BEN] } });
    const rules = new MemoryAccessRules(rolesGroups);
    rules.addSpace(SPACE, 'Knowledge');
    const access = new AccessControlService({ rules, principals: rolesGroups, spaces: () => [space] });
    const root = rulesOf('read:\n  - group/Sales\n  - deny Ben <ben@acme.test>\nwrite:\n  - group/Legal');
    await importAccessRules(rules, await rolesGroups.current(), {
      spaceId: SPACE,
      files: [],
      above: [root],
      kindReaders: { kinds: ['role', 'group'], rootRules: root },
    });
    for (const kind of ['role', 'group']) {
      expect(await access.canOnKind(ANA, kind, 'read')).toBe(true);
      // Only the read rules are brought over: a writer of the old root is not a reader of the kind.
      expect(await access.canOnKind(BEN, kind, 'read')).toBe(false);
      expect(await access.canOnKind(ANA, kind, 'write')).toBe(false);
      expect(await access.canOnKind(ADMIN, kind, 'write')).toBe(true);
    }
    // A kind that has rules already is left as it is.
    await importAccessRules(rules, await rolesGroups.current(), {
      spaceId: SPACE,
      files: [],
      kindReaders: { kinds: ['role'], rootRules: rulesOf('read:\n  - everyone') },
    });
    access.rulesChanged([]);
    expect(await access.canOnKind('nobody@acme.test', 'role', 'read')).toBe(false);
  });

  it('says the rules one file was under, its own and those of the folders above, the stricter where they disagree', async () => {
    const known = await (await rolesGroupsOf({ roles: { Admin: [ADMIN] }, groups: { Sales: [ANA] } })).current();
    const root = rulesOf('read:\n  - everyone\nwrite:\n  - Admin');
    const folder = rulesOf('read:\n  - group/Sales');
    expect(rulesOfFile('# No frontmatter\n', [root, folder], known).rules).toEqual([
      { principal: { kind: 'group', name: 'Sales' }, verb: 'read', deny: false },
      { principal: { kind: 'everyone' }, verb: 'read', deny: false },
      { principal: { kind: 'role', name: 'Admin' }, verb: 'write', deny: false },
    ]);
    // A folder that closes itself keeps the farther grants out, and its owner in.
    const closed = rulesOf(`owner:\n  - Ben <${BEN}>\nread:\n  - deny everyone`);
    const own = rulesOfFile('---\nid: note\n---\n', [root, closed], known);
    expect(own.rules).toEqual([
      { principal: { kind: 'everyone' }, verb: 'read', deny: true },
      { principal: { kind: 'person', email: BEN, displayName: 'Ben' }, verb: 'owner', deny: false },
    ]);
    expect(own.skipped.join(' ')).toContain('Admin');
  });

  it('writes nothing the second time', async () => {
    const w = await world({ 'access.md': rulesOf('read:\n  - group/Sales') });
    const again = await importAccessRules(w.rules, await w.rolesGroups.current(), {
      spaceId: SPACE,
      files: [{ path: 'access.md', text: rulesOf('read:\n  - group/Sales') }],
    });
    expect(again.nodeIds).toEqual([]);
  });

  it('puts the rules of a folder above the space under the space\'s own, keeping the stricter answer', async () => {
    const rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN] }, groups: { Sales: [ANA], Legal: [BEN] } });
    const rules = new MemoryAccessRules(rolesGroups);
    rules.addSpace(SPACE, 'Knowledge');
    rules.putNode(SPACE, 'Notes.md', 'file');
    const outcome = await importAccessRules(rules, await rolesGroups.current(), {
      spaceId: SPACE,
      files: [{ path: 'access.md', text: rulesOf('read:\n  - deny group/Sales') }],
      above: [rulesOf('read:\n  - group/Sales\n  - group/Legal')],
    });
    const access = new AccessControlService({ rules, principals: rolesGroups, spaces: () => [space] });
    // The space's own rule decided for Sales. The grant to Legal from above is not kept: a nearer rule denies read to someone.
    expect(await access.canRead(WS, ANA, 'Knowledge/Notes.md')).toBe(false);
    expect(await access.canRead(WS, BEN, 'Knowledge/Notes.md')).toBe(false);
    expect(outcome.skipped.join(' ')).toContain('Legal');
  });
});
