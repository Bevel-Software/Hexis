import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { repositoryKeyOfWorkspaceId } from '../../../shared/workspace-id.js';
import { MemoryAccessRules, type IAccessRequestStore } from '../../access-index/index.js';
import type { AuthService } from '../../auth/auth.service.js';
import type { RolesGroups } from '../../roles-groups/index.js';
import type { SpaceView } from '../../spaces/index.js';
import type { VersionControlEventBus } from '../../version-control/event-bus.js';
import { AccessControlService } from '../access-control.service.js';
import { importAccessRules } from '../access-import.js';
import { AccessMutationService } from '../access-mutation.service.js';
import { AccessRequestsService } from '../access-requests.service.js';
import { createAccessRoutes } from '../access.routes.js';
import { UserAccessRemovalService } from '../user-access-removal.service.js';
import { usersDbDouble } from './users-db-double.js';

/**
 * A personal folder is its owner's alone. An Admin holds the floor at the
 * top of a space, and still does not read, write or change the rules of a
 * personal folder inside it. A personal space has no Admin floor at all.
 */

const KB = 'knowledge-base';
const WS = 'main';
const ADMIN = 'admin@acme.test';
const ADA = 'ada@acme.test';
const STRANGER = 'sam@acme.test';
const VERBS = ['read', 'write', 'download', 'owner'] as const;

const shared: SpaceView = {
  id: 'space-plugins',
  app: 'knowledge',
  name: 'Plugins',
  kind: 'space',
  repositoryKey: repositoryKeyOfWorkspaceId(WS),
  folder: 'Plugins',
  formerNames: [],
} as SpaceView;
const personal: SpaceView = { ...shared, id: 'space-ada', name: 'Ada', kind: 'personal', folder: 'Home/ada' } as SpaceView;
const SPACES = [shared, personal];

const rulesFile = (body: string) => `---\n---\n${body}\n`;
/** The rules a personal folder is made with: nobody but its owner. */
const PERSONAL = rulesFile(`read:\n  - deny everyone\n  - Ada <${ADA}>\nowner:\n  - Ada <${ADA}>`);
const MINE = 'Plugins/personal-ada';
const NOTE = `${MINE}/notes/Note.md`;

interface World {
  rolesGroups: RolesGroups;
  rules: MemoryAccessRules;
  access: AccessControlService;
  mutation: AccessMutationService;
}

async function world(): Promise<World> {
  const rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN] } });
  const rules = new MemoryAccessRules(rolesGroups);
  const trees: Record<string, Record<string, string>> = {
    [shared.id]: {
      'access.md': rulesFile('read:\n  - everyone\nwrite:\n  - Admin\ndownload:\n  - Admin'),
      'personal-ada/access.md': PERSONAL,
      'personal-ada/notes/Note.md': '# Note\n',
      'team/Page.md': '# Page\n',
    },
    [personal.id]: {
      'access.md': rulesFile(`owner:\n  - Ada <${ADA}>`),
      'Diary.md': '# Diary\n',
      'Deep/Entry.md': '# Entry\n',
    },
  };
  for (const [spaceId, files] of Object.entries(trees)) {
    rules.addSpace(spaceId, spaceId);
    const folders = new Set<string>();
    for (const file of Object.keys(files)) {
      const parts = file.split('/');
      for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    }
    for (const folder of folders) rules.putNode(spaceId, folder, 'folder');
    for (const file of Object.keys(files)) rules.putNode(spaceId, file, 'file');
    await importAccessRules(rules, await rolesGroups.current(), { spaceId, files: Object.entries(files).map(([path, text]) => ({ path, text })) });
  }
  const spaces = () => SPACES;
  const access = new AccessControlService({ rules, principals: rolesGroups, spaces });
  const mutation = new AccessMutationService({ rules, accessControl: access, spaces, principals: rolesGroups });
  return { rolesGroups, rules, access, mutation };
}

const can = (access: AccessControlService, email: string, verb: (typeof VERBS)[number], path: string): Promise<boolean> =>
  ({ read: access.canRead, write: access.canWrite, download: access.canDownload, owner: access.canOwner })[verb].call(access, WS, email, path);

describe('a personal folder inside a space', () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
  });

  it('shuts an Admin out of every verb, on the folder and on what is in it, while the floor holds beside it', async () => {
    for (const path of [MINE, NOTE, `${MINE}/New.md`]) {
      for (const verb of VERBS) {
        expect(await can(w.access, ADMIN, verb, path), `${verb} ${path}`).toBe(false);
        expect(await can(w.access, STRANGER, verb, path), `${verb} ${path}`).toBe(false);
      }
      expect(await can(w.access, ADA, 'read', path)).toBe(true);
      expect(await can(w.access, ADA, 'write', path)).toBe(true);
    }
    expect(await w.access.canWrite(WS, ADMIN, 'Plugins/team/Page.md')).toBe(true);
    expect(await w.access.canRead(WS, ADMIN, 'Plugins')).toBe(true);
  });

  it('is in no listing an Admin gets, and names no Admin among who holds it', async () => {
    const listed = await w.access.canReadBatch(WS, ADMIN, [MINE, NOTE, 'Plugins/team/Page.md']);
    expect(Object.fromEntries(listed)).toEqual({ [MINE]: false, [NOTE]: false, 'Plugins/team/Page.md': true });
    for (const holders of [await w.access.eligibleReaders(WS, NOTE), await w.access.eligibleWriters(WS, NOTE), await w.access.eligibleOwners(WS, NOTE)]) {
      expect(holders.roles).not.toContain('Admin');
      expect(holders.users.map((user) => user.email)).toEqual([ADA]);
    }
    expect((await w.access.eligibleWriterEmails(WS, NOTE)).has(ADMIN)).toBe(false);
    const why = await w.access.explainAccess(WS, ADMIN, 'file', NOTE);
    for (const verb of VERBS) expect(why[verb].allowed, verb).toBe(false);
  });
});

describe('a personal space', () => {
  it('has no Admin floor: at its top, inside it, and where no rule gives a verdict', async () => {
    const w = await world();
    for (const path of ['Home/ada', 'Home/ada/Diary.md', 'Home/ada/Deep/Entry.md', 'Home/ada/Not/There.md']) {
      for (const verb of VERBS) expect(await can(w.access, ADMIN, verb, path), `${verb} ${path}`).toBe(false);
      for (const verb of VERBS) expect(await can(w.access, ADA, verb, path), `${verb} ${path}`).toBe(true);
    }
    expect((await w.access.eligibleWriters(WS, 'Home/ada/Diary.md')).roles).not.toContain('Admin');
    expect((await w.access.explainAccess(WS, ADMIN, 'file', 'Home/ada/Diary.md')).write).toMatchObject({ allowed: false });
    // With no rule at all in it, nobody holds anything: there is no floor to fall to.
    await w.rules.write({ userId: null }, (writer) => writer.clear({ spaceId: personal.id, path: '' }));
    w.access.rulesChanged([]);
    expect(await w.access.canRead(WS, ADMIN, 'Home/ada/Diary.md')).toBe(false);
    expect(await w.access.canWrite(WS, ADMIN, 'Home/ada')).toBe(false);
  });
});

describe('changing the rules of a personal folder', () => {
  let w: World;
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    w = await world();
    const users: Record<string, { id: string; email: string; name: string }> = {
      admin: { id: 'admin', email: ADMIN, name: 'Admin' },
      stranger: { id: 'stranger', email: STRANGER, name: 'Sam' },
      ada: { id: 'ada', email: ADA, name: 'Ada' },
    };
    const app = express();
    app.use(express.json());
    app.use('/api', (req, _res, next) => {
      (req as unknown as { userId: string }).userId = String(req.headers['x-user']);
      next();
    });
    app.use(
      '/api',
      createAccessRoutes(
        w.access,
        w.mutation,
        w.rules,
        { getUserById: async (id: string) => users[id] ?? null } as unknown as AuthService,
        { whileSwitchedOn: async (_email: string, write: () => Promise<void>) => write() },
        { emit: () => {} } as unknown as VersionControlEventBus,
        usersDbDouble(),
        testKbContext({ kbDirName: KB }),
      ),
    );
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const post = async (who: string, route: 'grant' | 'revoke', body: Record<string, unknown>) => {
    const res = await fetch(`${baseUrl}/api/workspace/${WS}/access/${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user': who },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: JSON.stringify(await res.json()) };
  };

  it('refuses an Admin a grant, a revoke and a restriction exactly as it refuses a stranger', async () => {
    const before = (await w.rules.snapshot()).rules.length;
    const self = { kind: 'user', email: ADMIN, displayName: 'Admin' };
    const owner = { kind: 'user', email: ADA, displayName: 'Ada' };
    // Something that is there, and something that is not: the answers must not tell them apart.
    const targets = [
      { path: `${KB}/${MINE}`, kind: 'folder' },
      { path: `${KB}/${NOTE}`, kind: 'file' },
      { path: `${KB}/${MINE}/notes/Guess.md`, kind: 'file' },
    ];
    const answers = new Set<string>();
    for (const target of targets) {
      const asks: Array<['grant' | 'revoke', Record<string, unknown>]> = [
        ['grant', { ...target, verb: 'read', principal: self }],
        ['grant', { ...target, verb: 'owner', principal: self }],
        ['revoke', { ...target, principal: owner }],
        ['revoke', { ...target, principal: owner, verb: 'read', mode: 'deny-here' }],
      ];
      for (const [route, body] of asks) {
        const asAdmin = await post('admin', route, body);
        const asStranger = await post('stranger', route, body);
        expect(asAdmin.status, `${route} ${target.path}`).toBe(403);
        expect(asAdmin).toEqual(asStranger);
        // The refusal says the caller cannot read the path, and names nobody who can.
        expect(asAdmin.body).not.toContain('Ada');
        expect(asAdmin.body).not.toContain(ADA);
        answers.add(asAdmin.body.split(target.path.slice(KB.length + 1)).join('<path>'));
      }
    }
    expect(answers.size).toBe(1);
    expect((await w.rules.snapshot()).rules.length).toBe(before);
    expect(await w.access.canRead(WS, ADMIN, NOTE)).toBe(false);
  });

  it('lets the owner change them, and keeps the record of it from an Admin', async () => {
    const granted = await post('ada', 'grant', { path: `${KB}/${NOTE}`, kind: 'file', verb: 'read', principal: { kind: 'user', email: STRANGER, displayName: 'Sam' } });
    expect(granted.status).toBe(200);
    expect(await w.access.canRead(WS, STRANGER, NOTE)).toBe(true);
    // A change the Admin may see, beside it.
    await w.mutation.grant(WS, 'folder', 'Plugins/team', 'read', { kind: 'user', email: STRANGER, displayName: 'Sam' }, { userId: 'admin' });

    const all = await fetch(`${baseUrl}/api/access/changes`, { headers: { 'x-user': 'admin' } });
    const labels = ((await all.json()) as { changes: { nodeLabel: string; action: string }[] }).changes
      .filter((change) => change.action !== 'import')
      .map((change) => change.nodeLabel);
    expect(labels).toEqual([`${shared.id}/team`]);
    const note = await w.rules.nodeAt({ spaceId: shared.id, path: 'personal-ada/notes/Note.md' });
    const one = await fetch(`${baseUrl}/api/access/changes?node=${note!.id}`, { headers: { 'x-user': 'admin' } });
    expect(((await one.json()) as { changes: unknown[] }).changes).toEqual([]);
  });

  it('does not let an Admin answer a request for access to it', async () => {
    const requests = new AccessRequestsService({ store: {} as IAccessRequestStore, rules: w.rules, accessControl: w.access, spaces: () => SPACES });
    expect(await requests.mayAnswer(WS, ADMIN, MINE)).toBe(false);
    expect(await requests.mayAnswer(WS, ADMIN, NOTE)).toBe(false);
    expect(await requests.mayAnswer(WS, ADA, MINE)).toBe(true);
    expect(await requests.mayAnswer(WS, ADMIN, 'Plugins/team')).toBe(true);
  });

  it('still takes an erased person out of the rules inside it', async () => {
    await w.mutation.grant(WS, 'file', NOTE, 'read', { kind: 'user', email: STRANGER, displayName: 'Sam' }, { userId: 'ada' });
    const removal = new UserAccessRemovalService(w.rolesGroups, w.rules, w.access, () => SPACES, []);
    await removal.remove({ id: 'admin', email: ADMIN, name: 'Admin' } as never, STRANGER, 'erased-1');
    expect(await w.access.canRead(WS, STRANGER, NOTE)).toBe(false);
    expect(await w.access.canRead(WS, ADA, NOTE)).toBe(true);
  });
});
