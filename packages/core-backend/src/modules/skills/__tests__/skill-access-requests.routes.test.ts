import { primaryBranch } from '../../../__tests__/branch-refs.js';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';

import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH } from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
import { accessOverMemory } from '../../../__tests__/real-access.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { releasedPlacesOf } from '../../../__tests__/released-places.js';
import { MemoryAccessRequests } from '../../../__tests__/memory-access-requests.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import { repositoryKeyOfWorkspaceId, workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { importAccessRules } from '../../access/access-import.js';
import { AccessRequestsService } from '../../access/access-requests.service.js';
import type { AccessControlService } from '../../access/access-control.service.js';
import type { SpaceView } from '../../spaces/index.js';
import type { ISkillService } from '../skills.contract.js';
import { createSkillAccessRequestRoutes } from '../skill-access-requests.routes.js';

/**
 * Asking to edit a skill: the ask is one row, whoever may change the skill's
 * rules sees and answers it, and an approval lets the requester write at
 * once. The rules and the requests are the real ones, kept in memory.
 */

const WS = workspaceIdForBranch(DEFAULT_BRANCH);
const FOLDER = 'Skills/Eng/deploy';
const SKILL = `${FOLDER}/SKILL.md`;
const ADMIN = 'admin@x.io';
const EVE = { id: 'u-eve', email: 'eve@x.io', name: 'Eve' };
const MIA = { id: 'u-mia', email: 'mia@x.io', name: 'Mia' };
const SAM = { id: 'u-sam', email: 'sam@x.io', name: 'Sam' };
const PEOPLE = [EVE, MIA, SAM, { id: 'u-admin', email: ADMIN, name: 'Admin' }];

describe('the routes of a request to edit a skill', () => {
  let server: Server;
  let access: AccessControlService;
  let store: MemoryAccessRequests;
  let call: (as: string | null, method: string, rest: string) => Promise<Response>;

  beforeEach(async () => {
    const rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN] } });
    const space = { id: 'space-all', app: 'knowledge', name: 'All', kind: 'space', repositoryKey: repositoryKeyOfWorkspaceId(WS), folder: '', formerNames: [] } as SpaceView;
    const made = accessOverMemory(rolesGroups, { spaces: [space] });
    access = made.access;
    made.rules.addSpace(space.id, 'All');
    for (const folder of ['Skills', 'Skills/Eng', FOLDER]) made.rules.putNode(space.id, folder, 'folder');
    made.rules.putNode(space.id, SKILL, 'file');
    // Everyone reads the skills; Eve edits this one.
    await importAccessRules(made.rules, await rolesGroups.current(), {
      spaceId: space.id,
      files: [
        { path: 'Skills/access.md', text: '---\n---\nread:\n  - everyone\n' },
        { path: `${FOLDER}/access.md`, text: '---\n---\nwrite:\n  - Eve <eve@x.io>\n' },
      ],
    });
    store = new MemoryAccessRequests();
    const requests = new AccessRequestsService({ store, rules: made.rules, accessControl: access, spaces: () => [space] });
    // The catalogue as the caller sees it: the one skill, for whoever may read it.
    const skillService = {
      listSkills: async (email?: string) => (email && (await access.canRead(WS, email, SKILL)) ? [{ name: 'deploy', description: '', path: FOLDER }] : []),
    } as unknown as ISkillService;

    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createSkillAccessRequestRoutes({
        skillService,
        requests,
        resolveUser: async (req) => PEOPLE.find((person) => person.email === req.header('x-caller')) ?? null,
        places: releasedPlacesOf(testKbContext()),
      }),
    );
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/skills`;
    call = (as, method, rest) => fetch(`${base}${rest}`, { method, headers: as ? { 'x-caller': as } : {} });
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  const ask = async (as: string): Promise<string> => ((await (await call(as, 'POST', '/deploy/access-request')).json()) as { id: string }).id;

  it('401s without a caller, and 404s a skill the caller does not see', async () => {
    expect((await call(null, 'POST', '/deploy/access-request')).status).toBe(401);
    const unknown = await call(MIA.email, 'POST', '/nope/access-request');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'Unknown skill', kind: 'unknown-skill' });
    expect(store.rows).toEqual([]);
  });

  it('records the ask as one row for write, and gives nothing yet', async () => {
    const res = await call(MIA.email, 'POST', '/deploy/access-request');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; id: string };
    expect(body).toEqual({ ok: true, id: expect.any(String) });
    // Asking twice leaves one request.
    expect(await ask(MIA.email)).toBe(body.id);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({ requesterEmail: MIA.email, verb: 'write', status: 'pending' });
    expect(await access.canWrite(WS, MIA.email, SKILL)).toBe(false);
  });

  it('refuses someone who can already edit the skill', async () => {
    for (const editor of [EVE.email, ADMIN]) {
      const res = await call(editor, 'POST', '/deploy/access-request');
      expect(res.status, editor).toBe(409);
      expect(await res.json()).toMatchObject({ kind: 'already-writable' });
    }
    expect(store.rows).toEqual([]);
  });

  it('lists the requests for whoever may change the rules of the skill, and for nobody else', async () => {
    const id = await ask(MIA.email);
    const listed = (await (await call(EVE.email, 'GET', '/deploy/access-requests')).json()) as { requests: Record<string, unknown>[] };
    expect(listed.requests).toEqual([expect.objectContaining({ id, requesterEmail: MIA.email, requesterName: 'Mia', level: 'write' })]);
    for (const other of [MIA.email, SAM.email]) {
      expect(await (await call(other, 'GET', '/deploy/access-requests')).json()).toEqual({ requests: [] });
    }
  });

  it('an approval by an editor lets the requester write at once; nobody else may approve', async () => {
    const id = await ask(MIA.email);
    for (const other of [MIA.email, SAM.email]) {
      const res = await call(other, 'POST', `/deploy/access-requests/${id}/approve`);
      expect(res.status, other).toBe(404);
    }
    expect(await access.canWrite(WS, MIA.email, SKILL)).toBe(false);

    const res = await call(EVE.email, 'POST', `/deploy/access-requests/${id}/approve`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, state: 'approved' });
    expect(await access.canWrite(WS, MIA.email, SKILL)).toBe(true);
    expect(await access.canOwner(WS, MIA.email, SKILL)).toBe(false);
    expect(await access.canWrite(WS, SAM.email, SKILL)).toBe(false);
    // Answered once.
    expect((await call(EVE.email, 'POST', `/deploy/access-requests/${id}/approve`)).status).toBe(404);
  });

  it('a decline gives nothing, and the person may ask again', async () => {
    const id = await ask(MIA.email);
    const res = await call(EVE.email, 'POST', `/deploy/access-requests/${id}/decline`);
    expect(await res.json()).toEqual({ ok: true, state: 'declined' });
    expect(await access.canWrite(WS, MIA.email, SKILL)).toBe(false);
    expect(await ask(MIA.email)).not.toBe(id);
  });
});
