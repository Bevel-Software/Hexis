import { primaryBranch } from '../../../__tests__/branch-refs.js';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { testKbContext } from '../../../__tests__/kb-context.js';
import { createToolHandlerFactory, registerWorkspaceTools, RoutineWritePolicyService, VersionControlHooks } from '../../../__tests__/tool-wiring.js';
import { ToolRegistry } from '../../tool-registry/index.js';
import type { ToolContext } from '../../tool-helpers/index.js';
import { ToolDescriptionNotes } from '../../workspace/index.js';
import { createAccessTools } from '../index.js';
import { KB, SPACE_ID, routesWorld, rulesFile, type RoutesWorld, type RoutesWorldSeed } from './access-routes-world.js';
import { fixedSpaceDirectory } from '../../../__tests__/released-places.js';
import type { SpaceView } from '../../spaces/index.js';
import { PRIMARY_REPOSITORY_KEY } from '../../../shared/workspace-id.js';

/**
 * `get_access` and `set_access` through their tool routes, over the real
 * access service and write side with the rules kept in memory. The same
 * policy as the Share dialog: who may change what, which refusals, and the
 * record each change leaves.
 */

const ADMIN = 'root@bevel.software';
const OLIVE = 'olive@bevel.software';
const ENG = 'eng@bevel.software';
const ADA = 'ada@bevel.software';
const STRANGER = 'sam@bevel.software';
const BOB = 'Bob <bob@bevel.software>';
const BOB_EMAIL = 'bob@bevel.software';

const page = (frontmatter = ''): string => `---\nnodeType: process\n${frontmatter}---\n# Page\n`;

/** Everyone reads the top, Admin writes it. Sales is Olive's. Home/ada is Ada's alone. */
const FILES: Record<string, string> = {
  'access.md': rulesFile('read:\n  - everyone\nwrite:\n  - Admin'),
  'Sales/access.md': rulesFile(`owner:\n  - Olive <${OLIVE}>`),
  'Sales/Deal.md': page(),
  'Secret/access.md': rulesFile('read:\n  - deny everyone\n  - Admin'),
  'Secret/Plan.md': page(),
  'Home/ada/access.md': rulesFile(`read:\n  - deny everyone\n  - Ada <${ADA}>\nowner:\n  - Ada <${ADA}>`),
  'Home/ada/Note.md': page(),
};

type Holder = { principal: string; from: string; path?: string };
type Answer = {
  path: string;
  target: string;
  read: Holder[];
  write: Holder[];
  download: Holder[];
  owner: Holder[];
  denied: string[];
  mayChange: boolean;
  changed?: boolean;
  error?: string;
  kind?: string;
};

/** A space over each top folder of the fixture, in the first repository. */
const SPACES: SpaceView[] = ['Sales', 'Secret', 'Home'].map((folder) => ({
  id: `space-${folder}`,
  app: 'knowledge',
  name: folder,
  kind: 'space',
  repositoryKey: PRIMARY_REPOSITORY_KEY,
  folder,
  formerNames: [],
}));

interface ToolWorld {
  world: RoutesWorld;
  call(as: string, tool: 'get_access' | 'set_access', body: Record<string, unknown>): Promise<{ status: number; body: Answer }>;
  close(): Promise<void>;
}

async function toolWorld(seed: RoutesWorldSeed = {}): Promise<ToolWorld> {
  const world = await routesWorld({ roles: { Admin: [ADMIN], Engineer: [ENG] }, groups: { 'Field Team': ['fay@bevel.software', OLIVE], 'Hidden Crew': ['fay@bevel.software'] }, files: FILES, ...seed });
  const kb = testKbContext({ kbDirName: KB });
  // One workflow and two tickets of it: nodes outside any space.
  const deploy = world.rules.putNodeOutside('workflow', 'deploy');
  const tickets = new Map(['open', 'private'].map((name) => [name, world.rules.putNodeOutside('ticket', name)]));
  let caller = STRANGER;
  const resolve = async (auth: { scope: 'read' | 'write'; source: 'internal' | 'external' }, signal: AbortSignal, sessionId?: string): Promise<ToolContext> =>
    ({
      user: { id: caller, email: caller, name: caller },
      scope: auth.scope,
      source: auth.source,
      sessionId,
      abortSignal: signal,
      workspaceService: {} as never,
      versionControlService: {} as never,
      events: {} as never,
      getFilesystem: async () => {
        throw new Error('the access tools read no files');
      },
    }) as ToolContext;
  const router = express.Router();
  registerWorkspaceTools(
    new ToolRegistry(),
    router,
    (req, _res, next) => {
      req.toolAuth = { source: 'internal', userId: caller, scope: 'write' };
      next();
    },
    createToolHandlerFactory(resolve as never),
    {} as never,
    world.access,
    kb,
    { recoveryBotEmail: 'recovery-bot@bevel.local', hooks: new VersionControlHooks(), notes: new ToolDescriptionNotes() },
    new RoutineWritePolicyService(),
    {} as never,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    // As the composition root: a path names its space, and the space directory gives it its repository's
    // default branch (since 61efda926 the handler no longer turns the plain default name into one).
    fixedSpaceDirectory(kb, SPACES),
    undefined,
    createAccessTools({
      accessControl: world.access,
      mutation: world.mutation,
      rules: world.rules,
      kbDirName: KB,
      kinds: (kind) => kind === 'role' || kind === 'group' || kind === 'workflow' || kind === 'ticket',
      // Tickets follow their workflow, as a distribution registers its kinds.
      chainOf: (kind) =>
        kind === 'ticket'
          ? async (name) => (tickets.has(name) ? { kind: 'workflow', nodeIds: [deploy, tickets.get(name)!] } : null)
          : kind === 'workflow'
            ? async (name) => (name === 'deploy' ? { kind: 'workflow', nodeIds: [deploy] } : null)
            : null,
    }),
  );
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  const server = await new Promise<Server>((r) => {
    const s = app.listen(0, () => r(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    world,
    call: async (as, tool, body) => {
      caller = as;
      const res = await fetch(`${base}/api/agent/tools/${tool}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: (text ? JSON.parse(text) : {}) as Answer };
    },
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      await world.close();
    },
  };
}

const principals = (holders: Holder[]): string[] => holders.map((h) => h.principal).sort();

describe('get_access and set_access', () => {
  let t: ToolWorld | null = null;
  afterEach(async () => {
    await t?.close();
    t = null;
  });
  const set = (as: string, path: string, action: string, verb: string, principal: string) =>
    t!.call(as, 'set_access', { path, action, verb, principal });
  const get = (as: string, path: string) => t!.call(as, 'get_access', { path });

  it('reads who holds each verb on a folder, with where it comes from', async () => {
    t = await toolWorld();
    const res = await get(OLIVE, `${KB}/Sales/Deal.md`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.target).toBe('file');
    expect(res.body.mayChange).toBe(true);
    expect(res.body.owner).toContainEqual({ principal: expect.stringMatching(new RegExp(`<${OLIVE}>$`)), from: 'folder above', path: `${KB}/Sales` });
    expect(principals(res.body.read)).toContain('everyone');
    // Someone who may only read sees the access and may not change it.
    const other = await get(STRANGER, `${KB}/Sales`);
    expect(other.status).toBe(200);
    expect(other.body).toMatchObject({ target: 'folder', mayChange: false });
  });

  it('a change that would take away the caller\'s own right to change it is put back and refused, until confirmed', async () => {
    t = await toolWorld();
    const deal = `${KB}/Sales/Deal.md`;
    // Olive is in the group, so denying the group shuts her out with it.
    const refused = await set(OLIVE, deal, 'deny', 'read', 'group/Field Team');
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.kind).toBe('own-access');
    expect((await get(OLIVE, deal)).body).toMatchObject({ mayChange: true, denied: [] });
    // Her own grant, the same.
    expect((await set(OLIVE, `${KB}/Sales`, 'revoke', 'owner', `Olive <${OLIVE}>`)).body.kind).toBe('own-access');
    expect((await get(OLIVE, `${KB}/Sales`)).body.mayChange).toBe(true);

    const confirmed = await t.call(OLIVE, 'set_access', { path: deal, action: 'deny', verb: 'read', principal: 'group/Field Team', confirm: true });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body).toMatchObject({ changed: true, mayChange: false, read: [] });
    expect((await get(OLIVE, deal)).status).toBe(403);
  });

  it('grants and revokes on a folder, and denies on a file, each applying at once', async () => {
    t = await toolWorld();
    const granted = await set(OLIVE, `${KB}/Sales`, 'grant', 'write', BOB);
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    expect(granted.body.changed).toBe(true);
    expect(granted.body.write).toContainEqual({ principal: expect.stringMatching(new RegExp(`<${BOB_EMAIL}>$`)), from: 'this item' });
    expect(await t.world.rulesAt('Sales')).toContain(`write ${BOB_EMAIL}`);
    expect(await t.world.access.canWrite(primaryBranch('main'), BOB_EMAIL, 'Sales/Deal.md')).toBe(true);

    // The same grant again changes nothing.
    expect((await set(OLIVE, `${KB}/Sales`, 'grant', 'write', BOB)).body.changed).toBe(false);

    const denied = await set(OLIVE, `${KB}/Sales/Deal.md`, 'deny', 'write', BOB);
    expect(denied.status, JSON.stringify(denied.body)).toBe(200);
    expect(denied.body.changed).toBe(true);
    expect(denied.body.denied).toContainEqual(expect.stringMatching(new RegExp(`^deny .*<${BOB_EMAIL}>$`)));
    expect(await t.world.access.canWrite(primaryBranch('main'), BOB_EMAIL, 'Sales/Deal.md')).toBe(false);
    expect(await t.world.access.canWrite(primaryBranch('main'), BOB_EMAIL, 'Sales')).toBe(true);

    const revoked = await set(OLIVE, `${KB}/Sales`, 'revoke', 'write', BOB);
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect(revoked.body.changed).toBe(true);
    expect(await t.world.rulesAt('Sales')).not.toContain(`write ${BOB_EMAIL}`);
    expect(await t.world.access.canWrite(primaryBranch('main'), BOB_EMAIL, 'Sales')).toBe(false);
  });

  it('a grant takes away the denial of the same verb on the same item, so what a folder above grants counts again', async () => {
    t = await toolWorld();
    const deal = `${KB}/Sales/Deal.md`;
    const mayDownload = () => t!.world.access.canDownload(primaryBranch('main'), BOB_EMAIL, 'Sales/Deal.md');
    await set(OLIVE, `${KB}/Sales`, 'grant', 'download', BOB);
    await set(OLIVE, deal, 'deny', 'read', BOB);
    expect(await mayDownload()).toBe(false);

    const granted = await set(OLIVE, deal, 'grant', 'read', BOB);
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    expect(granted.body).toMatchObject({ changed: true, denied: [] });
    expect(await mayDownload()).toBe(true);

    // A denial of another verb is its own, and stays.
    await set(OLIVE, deal, 'deny', 'download', BOB);
    expect((await set(OLIVE, deal, 'grant', 'read', BOB)).body.denied).toEqual([`deny ${BOB}`]);
    expect(await mayDownload()).toBe(false);
  });

  it('spells a person as an access.md does: by the name they were granted under, in the holders and the denials', async () => {
    t = await toolWorld();
    await set(OLIVE, `${KB}/Sales`, 'grant', 'write', BOB);
    await set(OLIVE, `${KB}/Sales/Deal.md`, 'deny', 'read', BOB);
    expect((await get(OLIVE, `${KB}/Sales`)).body.write).toContainEqual({ principal: BOB, from: 'this item' });
    expect((await get(OLIVE, `${KB}/Sales/Deal.md`)).body.denied).toContain(`deny ${BOB}`);
    // Never an empty name before the address.
    expect(JSON.stringify((await get(OLIVE, `${KB}/Sales`)).body)).not.toContain('" <');
    expect(JSON.stringify((await get(OLIVE, `${KB}/Sales/Deal.md`)).body.denied)).not.toMatch(/deny\s+</);
  });

  // Fixed in 11a159d75: both spell a person from the roster's directory name, else the part of the address before the @.
  it('spells a person alike in the holders and the denials', async () => {
    t = await toolWorld();
    await set(OLIVE, `${KB}/Sales`, 'grant', 'write', BOB);
    await set(OLIVE, `${KB}/Sales/Deal.md`, 'deny', 'read', BOB);
    const holder = (await get(OLIVE, `${KB}/Sales`)).body.write.find((h: { principal: string }) => h.principal.includes(BOB_EMAIL))!.principal;
    expect((await get(OLIVE, `${KB}/Sales/Deal.md`)).body.denied).toContain(`deny ${holder}`);
  });

  it('grants to a role and a group, spelled as an access.md spells them', async () => {
    t = await toolWorld();
    expect((await set(OLIVE, `${KB}/Sales`, 'grant', 'read', 'Engineer')).status).toBe(200);
    expect((await set(OLIVE, `${KB}/Sales`, 'grant', 'read', 'group/Field Team')).status).toBe(200);
    expect(await t.world.rulesAt('Sales')).toEqual(expect.arrayContaining(['read role/Engineer', 'read group/Field Team']));
    const res = await get(OLIVE, `${KB}/Sales`);
    expect(principals(res.body.read)).toEqual(expect.arrayContaining(['role/Engineer', 'group/Field Team']));
    // A role that does not exist is refused, and nothing changes.
    const before = await t.world.allRules();
    const unknown = await set(OLIVE, `${KB}/Sales`, 'grant', 'read', 'role/Phoenix');
    expect(unknown.status).toBe(404);
    expect(await t.world.allRules()).toBe(before);
    // A group the caller is not in is refused like one that does not exist.
    const hidden = await set(OLIVE, `${KB}/Sales`, 'grant', 'read', 'group/Hidden Crew');
    const missing = await set(OLIVE, `${KB}/Sales`, 'grant', 'read', 'group/No Such Crew');
    expect([hidden.status, missing.status]).toEqual([404, 404]);
    expect(hidden.body.error!.replace('Hidden Crew', '<g>')).toBe(missing.body.error!.replace('No Such Crew', '<g>'));
    expect(await t.world.allRules()).toBe(before);
    // Everyone may be granted read only.
    expect((await set(OLIVE, `${KB}/Sales`, 'grant', 'write', 'everyone')).status).toBe(400);
    expect(await t.world.allRules()).toBe(before);
  });

  it('changes access on every node of a kind at Nodes/role, which an Admin may and a stranger may not', async () => {
    t = await toolWorld();
    const granted = await set(ADMIN, `${KB}/Nodes/role`, 'grant', 'read', 'Engineer');
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    expect(granted.body).toMatchObject({ target: 'kind', changed: true });
    expect(granted.body.read).toContainEqual({ principal: 'role/Engineer', from: 'this item' });
    expect(await t.world.access.canOnKind(ENG, 'role', 'read')).toBe(true);
    expect((await get(ENG, `${KB}/Nodes/role`)).body).toMatchObject({ target: 'kind', mayChange: false });

    const before = await t.world.allRules();
    const refused = await set(ENG, `${KB}/Nodes/role`, 'grant', 'read', BOB);
    expect(refused.status).toBe(403);
    expect(await t.world.allRules()).toBe(before);

    // One node of a kind is not where access is set.
    expect((await set(ADMIN, `${KB}/Nodes/role/admin`, 'grant', 'read', BOB)).status).toBe(400);
    // A kind there is none of answers like one the caller may not read.
    const none = await get(ADMIN, `${KB}/Nodes/nothing`);
    expect(none.status).toBe(403);
    expect(none.body.kind).toBe('not-readable');
  });

  it('answers the publish-first sentence for a path only a draft has', async () => {
    t = await toolWorld();
    const before = await t.world.allRules();
    const read = await get(OLIVE, `${KB}/Sales/Draft only.md`);
    expect(read.status).toBe(409);
    expect(read.body.kind).toBe('publish-first');
    expect(read.body.error).toMatch(/Publish this first/);
    const changed = await set(OLIVE, `${KB}/Sales/Draft only.md`, 'grant', 'read', BOB);
    expect(changed.status).toBe(409);
    expect(changed.body.kind).toBe('publish-first');
    expect(await t.world.allRules()).toBe(before);
  });

  it('refuses a caller who cannot read the target with the same answer whether it exists or not', async () => {
    t = await toolWorld();
    const before = await t.world.allRules();
    const answers = [];
    for (const name of ['Plan.md', 'Nothing here.md']) {
      for (const res of [await get(STRANGER, `${KB}/Secret/${name}`), await set(STRANGER, `${KB}/Secret/${name}`, 'grant', 'read', BOB)]) {
        expect(res.status).toBe(403);
        answers.push(JSON.stringify(res.body).split(name).join('<name>'));
      }
    }
    expect(new Set(answers).size).toBe(1);
    expect(await t.world.allRules()).toBe(before);
  });

  it('refuses an Admin on a personal folder exactly like a stranger', async () => {
    t = await toolWorld();
    const before = await t.world.allRules();
    for (const path of [`${KB}/Home/ada`, `${KB}/Home/ada/Note.md`]) {
      const asAdmin = [await get(ADMIN, path), await set(ADMIN, path, 'grant', 'read', BOB)];
      const asStranger = [await get(STRANGER, path), await set(STRANGER, path, 'grant', 'read', BOB)];
      expect(asAdmin.map((r) => r.status)).toEqual([403, 403]);
      expect(asAdmin.map((r) => r.body)).toEqual(asStranger.map((r) => r.body));
    }
    expect(await t.world.allRules()).toBe(before);
    // Its owner may.
    expect((await set(ADA, `${KB}/Home/ada`, 'grant', 'read', BOB)).status).toBe(200);
  });

  it('refuses a revoke of a grant from a folder above with 409 and that folder, and changes nothing', async () => {
    t = await toolWorld();
    expect((await set(OLIVE, `${KB}/Sales`, 'grant', 'write', BOB)).status).toBe(200);
    const before = await t.world.allRules();
    const res = await set(OLIVE, `${KB}/Sales/Deal.md`, 'revoke', 'write', BOB);
    expect(res.status).toBe(409);
    expect(res.body.kind).toBe('inherited');
    expect((res.body as unknown as { path: string }).path).toBe(`${KB}/Sales`);
    expect(res.body.error).toContain(`${KB}/Sales`);
    expect(await t.world.allRules()).toBe(before);
    expect(await t.world.access.canWrite(primaryBranch('main'), BOB_EMAIL, 'Sales/Deal.md')).toBe(true);
  });

  it('refuses a person who may read but not write the target, and changes nothing', async () => {
    t = await toolWorld();
    const before = await t.world.allRules();
    const res = await set(STRANGER, `${KB}/Sales`, 'grant', 'write', `Sam <${STRANGER}>`);
    expect(res.status).toBe(403);
    expect(await t.world.allRules()).toBe(before);
    expect(await t.world.access.canWrite(primaryBranch('main'), STRANGER, 'Sales')).toBe(false);
  });

  it('a node that follows another is read by whoever may read that one, until its own rules say otherwise', async () => {
    t = await toolWorld();
    const [workflow, open, secret] = [`${KB}/Nodes/workflow/deploy`, `${KB}/Nodes/ticket/open`, `${KB}/Nodes/ticket/private`];
    // With no rule anywhere, only an Admin reads it, and nobody else is told whether it is there.
    expect((await get(ENG, open)).body.kind).toBe('not-readable');
    expect((await get(ENG, `${KB}/Nodes/ticket/none`)).body.kind).toBe('not-readable');

    expect((await set(ADMIN, workflow, 'grant', 'read', 'Engineer')).body).toMatchObject({ changed: true, target: 'node' });
    expect((await get(ENG, open)).body).toMatchObject({
      target: 'node',
      read: [{ principal: 'role/Engineer', from: 'followed item', path: workflow }],
      mayChange: false,
    });

    // A private ticket: everyone is denied on it and its owner named. The workflow's readers and an Admin are out.
    expect((await set(ADMIN, secret, 'grant', 'owner', BOB)).status).toBe(200);
    expect((await set(BOB_EMAIL, secret, 'deny', 'read', 'everyone')).status).toBe(200);
    // An owner also reads, and nobody the workflow lets in is named: the denial here ends the walk.
    const mine = { principal: BOB, from: 'this item' };
    expect((await get(BOB_EMAIL, secret)).body).toMatchObject({ mayChange: true, read: [mine], write: [mine], owner: [mine], denied: ['deny everyone'] });
    expect((await get(ENG, secret)).body.kind).toBe('not-readable');
    expect((await get(ADMIN, secret)).body.kind).toBe('not-readable');
    const [deploy] = (await t.world.rules.snapshot()).rules.filter((rule) => rule.node.name === 'deploy');
    const [ticket] = (await t.world.rules.snapshot()).rules.filter((rule) => rule.node.name === 'private');
    const holders = await t.world.access.holdersOnNode('read', { kind: 'workflow', nodeIds: [deploy!.node.id, ticket!.node.id] });
    expect(holders).toMatchObject({ principals: [], users: [{ email: BOB_EMAIL }] });
    // The other ticket is as it was.
    expect((await get(ENG, open)).status).toBe(200);
  });

  it('the last person who may change a private node in no space cannot give that up; once somebody else may, they can', async () => {
    t = await toolWorld();
    const secret = `${KB}/Nodes/ticket/private`;
    await set(ADMIN, secret, 'grant', 'owner', BOB);
    await set(BOB_EMAIL, secret, 'deny', 'read', 'everyone');

    const refused = await set(BOB_EMAIL, secret, 'revoke', 'owner', BOB);
    expect(refused.status).toBe(409);
    expect(refused.body.kind).toBe('last-writer');
    expect((await get(BOB_EMAIL, secret)).body).toMatchObject({ mayChange: true, owner: [{ principal: BOB, from: 'this item' }] });

    expect((await set(BOB_EMAIL, secret, 'grant', 'write', 'Engineer')).status).toBe(200);
    // Somebody else may now: theirs to give up, once they say so.
    expect((await set(BOB_EMAIL, secret, 'revoke', 'owner', BOB)).body.kind).toBe('own-access');
    expect((await get(BOB_EMAIL, secret)).body.mayChange).toBe(true);
    const gaveUp = await t.call(BOB_EMAIL, 'set_access', { path: secret, action: 'revoke', verb: 'owner', principal: BOB, confirm: true });
    expect(gaveUp.body).toMatchObject({ changed: true, mayChange: false, write: [] });
    expect((await get(BOB_EMAIL, secret)).body.kind).toBe('not-readable');
    expect((await get(ENG, secret)).body).toMatchObject({ mayChange: true });
  });

  it('a node whose writers all come from what it follows cannot be made private to nobody, and its rules stay as they were', async () => {
    t = await toolWorld();
    const open = `${KB}/Nodes/ticket/open`;
    await set(ADMIN, `${KB}/Nodes/workflow/deploy`, 'grant', 'write', 'Engineer');
    const before = await t.world.allRules();
    const refused = await set(ENG, open, 'deny', 'read', 'everyone');
    expect(refused.status).toBe(409);
    expect(refused.body.kind).toBe('last-writer');
    expect(await t.world.allRules()).toBe(before);
  });

  it('records every change, with who made it and what it was', async () => {
    t = await toolWorld();
    const sales = (await t.world.rules.nodeAt({ spaceId: SPACE_ID, path: 'Sales' }))!;
    const deal = (await t.world.rules.nodeAt({ spaceId: SPACE_ID, path: 'Sales/Deal.md' }))!;
    const role = async () => (await t!.world.rules.changes({ limit: 500 })).filter((c) => c.nodeId !== sales.id && c.nodeId !== deal.id);
    const countBefore = (await t.world.rules.changes({ nodeId: sales.id, limit: 500 })).length;
    const kindBefore = (await role()).length;

    await set(OLIVE, `${KB}/Sales`, 'grant', 'write', BOB);
    await set(OLIVE, `${KB}/Sales/Deal.md`, 'deny', 'read', BOB);
    await set(OLIVE, `${KB}/Sales`, 'revoke', 'write', BOB);
    await set(ADMIN, `${KB}/Nodes/role`, 'grant', 'read', 'Engineer');

    const ofSales = (await t.world.rules.changes({ nodeId: sales.id, limit: 500 })).slice(0, -countBefore || undefined);
    expect(ofSales.map((c) => [c.action, c.verb, c.principalEmail])).toEqual([
      ['revoke', 'write', BOB_EMAIL],
      ['grant', 'write', BOB_EMAIL],
    ]);
    const ofDeal = await t.world.rules.changes({ nodeId: deal.id, limit: 500 });
    expect(ofDeal.map((c) => [c.action, c.verb, c.principalEmail])).toEqual([['deny', 'read', BOB_EMAIL]]);
    expect((await role()).length).toBe(kindBefore + 1);
  });
});
