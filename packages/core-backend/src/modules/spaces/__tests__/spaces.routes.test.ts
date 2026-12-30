import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { SpaceRefusedError } from '../space-names.js';
import { createSpacesRoutes } from '../spaces.routes.js';
import type { CreateSpaceRequest, SpaceSummary, UpdateSpaceRequest } from '../spaces.service.js';

/**
 * The spaces over HTTP: who is shown which space, who may make and change
 * one, and what a refused or malformed request is answered with. The service
 * is a table here; what it does with a request is its own suite.
 */

const MANAGER = 'mira@example.com';
const MANAGER_ID = '11111111-1111-4111-8111-111111111111';
const READER = 'ali@example.com';

const space = (over: Partial<SpaceSummary>): SpaceSummary => ({
  id: 'space-1',
  app: 'knowledge',
  name: 'Handbook', description: '',
  kind: 'space',
  source: 'hexis',
  repositoryKey: 'handbook',
  defaultBranch: '~handbook~main',
  folder: '',
  mirror: null,
  ...over,
});

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

async function harness(opts: { email?: string | null; hidden?: string[] } = {}) {
  const table: SpaceSummary[] = [
    space({}),
    space({ id: 'space-2', name: 'Finance', repositoryKey: 'finance' }),
    space({ id: 'space-3', app: 'skills', name: 'Skills', source: 'hexis', repositoryKey: 'primary', folder: 'Skills' }),
  ];
  const personal: Array<{ person: { userId: string; email: string; fullName: string }; app: 'knowledge' | 'skills' }> = [];
  const created: CreateSpaceRequest[] = [];
  const updated: Array<{ id: string; request: UpdateSpaceRequest }> = [];
  const removed: string[] = [];
  const email = opts.email === undefined ? MANAGER : opts.email;
  const app = express();
  app.use(express.json());
  app.use('/api/spaces', (req, _res, next) => {
    if (email) {
      req.userEmail = email;
      req.userId = MANAGER_ID;
    }
    next();
  });
  app.use(
    '/api/spaces',
    createSpacesRoutes({
      nameOf: async () => 'Mira',
      spaces: {
        ensurePersonal: async (person, app) => {
          personal.push({ person, app });
          return space({ id: 'personal-space', name: `${person.fullName}'s ${app === 'knowledge' ? 'Knowledge' : 'Skills and Tools'}`, app, kind: 'personal', source: 'database', repositoryKey: null, defaultBranch: null });
        },
        list: async (only, visible) => {
          const ofApp = table.filter((s) => !only || s.app === only);
          const shown = await Promise.all(ofApp.map(async (s) => !visible || (await visible(s))));
          return ofApp.filter((_, i) => shown[i]);
        },
        get: async (id) => table.find((s) => s.id === id) ?? null,
        create: async (request) => {
          if (request.name === 'Nodes') throw new SpaceRefusedError('"Nodes" cannot be the name of a space.', 400, 'space-name-invalid');
          created.push(request);
          return space({ id: 'space-new', name: request.name, app: request.app });
        },
        update: async (id, request) => {
          const found = table.find((s) => s.id === id);
          if (!found) return null;
          if (request.name === 'Stuck') throw new SpaceRefusedError('The space stays as it was. (Failed query: insert into "spaces")', 502, 'space-source-change-failed');
          updated.push({ id, request });
          return { ...found, name: request.name ?? found.name };
        },
        remove: async (id) => {
          if (!table.some((s) => s.id === id)) return false;
          removed.push(id);
          return true;
        },
        repositoryChoices: async () => ({
          connected: true,
          repositories: [{ fullName: 'acme/docs', url: 'https://github.com/acme/docs.git', spaces: 1 }],
        }),
        repositoryChoice: async (fullName, branch) =>
          fullName === 'acme/docs'
            ? { defaultBranch: 'main', branch: branch ?? 'main', branches: ['main', 'release'], folders: [{ folder: '', space: null }, { folder: 'guides', space: 'Guides' }] }
            : null,
      },
      mayManage: async (who) => who === MANAGER,
      owns: async (who, s) => {
        if (s.kind === 'personal') return true;
        if (s.name === 'Skills') throw new Error('the rules of this space cannot be read');
        return who === MANAGER && s.name === 'Handbook';
      },
      maySee: async (_who, s) => !(opts.hidden ?? []).includes(s.name),
      sync: async (id) => ({ ...table.find((s) => s.id === id)!, name: `${table.find((s) => s.id === id)!.name} (synced)` }),
    }),
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/spaces`;
  const call = async (method: string, path = '', body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
  };
  return { call, created, updated, removed, personal };
}

const names = (body: Record<string, unknown> | null) => (body!.spaces as SpaceSummary[]).map((s) => s.name);

describe('GET /api/spaces', () => {
  it('lists the spaces a person may read, and says whether they may manage spaces', async () => {
    const manager = await harness();
    const all = await manager.call('GET');
    expect(all.status).toBe(200);
    expect(names(all.body)).toEqual(['Handbook', 'Finance', 'Skills']);
    expect(all.body!.mayManage).toBe(true);

    const reader = await harness({ email: READER, hidden: ['Finance'] });
    const some = await reader.call('GET');
    expect(names(some.body)).toEqual(['Handbook', 'Skills']);
    expect(some.body!.mayManage).toBe(false);
  });

  it('lists one app when asked, and refuses an app there is not', async () => {
    const { call } = await harness();
    expect(names((await call('GET', '?app=skills')).body)).toEqual(['Skills']);
    const bad = await call('GET', '?app=agents');
    expect(bad.status).toBe(400);
    expect(bad.body!.kind).toBe('space-request-invalid');
  });

  it('answers 401 to a request with nobody signed in', async () => {
    const { call } = await harness({ email: null });
    expect((await call('GET')).status).toBe(401);
    expect((await call('POST', '', { app: 'knowledge', name: 'X' })).status).toBe(401);
  });
});

describe('making, changing and removing a space', () => {
  it('needs the "Create Spaces" role', async () => {
    const { call, created, updated, removed } = await harness({ email: READER });
    for (const res of [
      await call('POST', '', { app: 'knowledge', name: 'Sales' }),
      await call('PATCH', '/space-1', { name: 'Guide' }),
      await call('DELETE', '/space-1'),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body!.kind).toBe('space-role-missing');
    }
    expect([created, updated, removed]).toEqual([[], [], []]);
  });

  it('makes a space kept by Hexis, in the name of the person who asked', async () => {
    const { call, created } = await harness();
    const res = await call('POST', '', { app: 'knowledge', name: 'Sales' });
    expect(res.status).toBe(201);
    expect((res.body!.space as SpaceSummary).name).toBe('Sales');
    expect(created).toEqual([{ app: 'knowledge', name: 'Sales', createdBy: MANAGER_ID, creatorEmail: MANAGER }]);
  });

  it('makes a mirror with the address, token, branch, folder and settings given', async () => {
    const { call, created } = await harness();
    const mirror = {
      url: 'https://github.com/acme/docs',
      token: 'tkn',
      branch: 'main',
      folder: 'guides',
      syncDirection: 'both',
      crMirror: 'github',
    };
    expect((await call('POST', '', { app: 'skills', name: 'Guides', mirror })).status).toBe(201);
    expect(created).toEqual([{ app: 'skills', name: 'Guides', createdBy: MANAGER_ID, creatorEmail: MANAGER, mirror }]);
  });

  it('refuses a request it cannot read, before the service sees it', async () => {
    const { call, created } = await harness();
    for (const body of [
      { app: 'knowledge' },
      { app: 'agents', name: 'Sales' },
      { app: 'knowledge', name: 'Sales', mirror: {} },
      { app: 'knowledge', name: 'Sales', mirror: { url: 'https://github.com/acme/docs', syncDirection: 'read-only' } },
      { app: 'knowledge', name: 'Sales', mirror: { url: 'https://github.com/acme/docs', crMirror: 'bitbucket' } },
      { app: 'knowledge', name: 'Sales', mirror: { url: 'https://github.com/acme/docs', token: 12 } },
    ]) {
      const res = await call('POST', '', body);
      expect(res.status).toBe(400);
      expect(res.body!.kind).toBe('space-request-invalid');
    }
    expect(created).toEqual([]);
  });

  it('answers a refusal of the service with its status, message and kind', async () => {
    const { call } = await harness();
    const res = await call('POST', '', { app: 'knowledge', name: 'Nodes' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: '"Nodes" cannot be the name of a space.', kind: 'space-name-invalid' });
  });

  it('answers a change that failed with its status, and none of the failure\'s own words', async () => {
    const { call } = await harness();
    const res = await call('PATCH', '/space-1', { name: 'Stuck' });
    expect(res).toEqual({ status: 502, body: { error: 'Internal error.', requestId: expect.any(String) } });
  });

  it('changes a space, and turns change-request mirroring off with null', async () => {
    const { call, updated } = await harness();
    const res = await call('PATCH', '/space-1', { name: 'Guide', crMirror: null });
    expect(res.status).toBe(200);
    expect((res.body!.space as SpaceSummary).name).toBe('Guide');
    expect(updated).toEqual([{ id: 'space-1', request: { name: 'Guide', token: undefined, syncDirection: undefined, crMirror: null, by: MANAGER_ID } }]);
  });

  it('passes on where the content is to be kept from now on, and refuses a place there is not', async () => {
    const { call, updated } = await harness();
    expect((await call('PATCH', '/space-1', { source: { kind: 'hexis' } })).status).toBe(200);
    expect(updated[0]!.request.source).toEqual({ kind: 'hexis' });
    const mirror = { kind: 'mirror', url: 'https://git.example.com/acme/docs', token: 'secret', branch: 'main', syncDirection: 'both', crMirror: 'github' };
    expect((await call('PATCH', '/space-1', { source: mirror })).status).toBe(200);
    expect(updated[1]!.request).toMatchObject({ source: mirror, by: MANAGER_ID });
    for (const source of [{ kind: 'database' }, { kind: 'mirror' }, { kind: 'mirror', url: 'https://x', syncDirection: 'sideways' }, 'hexis']) {
      const res = await call('PATCH', '/space-1', { source });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ kind: 'space-request-invalid' });
    }
    expect(updated).toHaveLength(2);
  });

  it('passes a description and an app on, and refuses an app there is not', async () => {
    const { call, updated } = await harness();
    expect((await call('PATCH', '/space-1', { description: 'How we work.', app: 'skills' })).status).toBe(200);
    expect(updated[0]!.request).toMatchObject({ description: 'How we work.', app: 'skills' });
    expect((await call('PATCH', '/space-1', { app: 'agents' })).status).toBe(400);
    expect(updated).toHaveLength(1);
  });

  it('says of each space whether it is the person\'s own, and "not theirs" when that cannot be asked', async () => {
    const { call } = await harness();
    const listed = (await call('GET')).body!.spaces as Array<SpaceSummary & { owned: boolean }>;
    expect(listed.map((s) => [s.name, s.owned])).toEqual([
      ['Handbook', true],
      ['Finance', false],
      ['Skills', false],
    ]);
    expect(((await call('PATCH', '/space-1', { description: 'How we work.' })).body!.space as { owned: boolean }).owned).toBe(true);
  });

  it('offers the repositories a mirror can be picked from, to a person who may make spaces', async () => {
    const manager = await harness();
    const res = await manager.call('GET', '/repositories');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ connected: true, repositories: [{ fullName: 'acme/docs', url: 'https://github.com/acme/docs.git', spaces: 1 }] });
    const reader = await harness({ email: READER });
    expect((await reader.call('GET', '/repositories')).status).toBe(403);
  });

  it('answers what can be picked inside one of them: its branches, and its folders with the space each already is', async () => {
    const manager = await harness();
    const res = await manager.call('GET', '/repositories/acme/docs?branch=release');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      defaultBranch: 'main',
      branch: 'release',
      branches: ['main', 'release'],
      folders: [{ folder: '', space: null }, { folder: 'guides', space: 'Guides' }],
    });
    expect((await manager.call('GET', '/repositories/acme/other')).body).toMatchObject({ kind: 'repository-not-connected' });
    const reader = await harness({ email: READER });
    expect((await reader.call('GET', '/repositories/acme/docs')).status).toBe(403);
  });

  it('syncs a space for anyone who may read it, and answers 404 for one they may not', async () => {
    const reader = await harness({ email: 'reader@bevel.software', hidden: ['Finance'] });
    const res = await reader.call('POST', '/space-1/sync');
    expect(res.status).toBe(200);
    expect((res.body!.space as SpaceSummary).name).toBe('Handbook (synced)');
    expect((await reader.call('POST', '/space-2/sync')).status).toBe(404);
    expect((await reader.call('POST', '/space-9/sync')).status).toBe(404);
  });

  it('removes a space, and answers 404 for one there is not', async () => {
    const { call, removed } = await harness();
    expect((await call('DELETE', '/space-2')).status).toBe(204);
    expect(removed).toEqual(['space-2']);
    for (const res of [await call('DELETE', '/space-9'), await call('PATCH', '/space-9', { name: 'X' })]) {
      expect(res.status).toBe(404);
      expect(res.body!.kind).toBe('space-not-found');
    }
  });
});

describe('POST /api/spaces/personal', () => {
  it.each(['knowledge', 'skills'] as const)('makes the caller personal space of %s without the management capability', async (app) => {
    const h = await harness({ email: READER });
    const answer = await h.call('POST', '/personal', { app, userId: 'somebody-else', fullName: 'Not the caller' });
    expect(answer.status).toBe(200);
    expect(h.personal).toEqual([{ person: { userId: MANAGER_ID, email: READER, fullName: 'Mira' }, app }]);
    expect(answer.body?.space).toMatchObject({ kind: 'personal', source: 'database', app, owned: true, defaultBranch: null });
    expect(h.created).toEqual([]);
  });

  it('requires a signed in caller', async () => {
    const h = await harness({ email: null });
    expect((await h.call('POST', '/personal', { app: 'knowledge' })).status).toBe(401);
    expect(h.personal).toEqual([]);
  });

  it('refuses an app that is not a space app', async () => {
    const h = await harness({ email: READER });
    expect((await h.call('POST', '/personal', { app: 'files' })).status).toBe(400);
    expect(h.personal).toEqual([]);
  });
});
