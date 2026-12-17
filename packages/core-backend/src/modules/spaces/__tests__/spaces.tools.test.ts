import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createToolHandlerFactory } from '../../../__tests__/tool-wiring.js';
import { ToolRegistry } from '../../tool-registry/index.js';
import type { ToolContext } from '../../tool-helpers/index.js';
import { registerSpacesTools, type CreateSpaceRequest, type SpaceSummary } from '../index.js';

/**
 * `create_space` over its route: what it asks of the service the app's New
 * space dialog uses, and what it refuses before that. Which names and
 * repositories the service takes is the service's own suite.
 */

const APP = 'https://kb.example';
const KB_REPO = { fullName: 'Acme/Handbook', url: 'https://github.com/Acme/Handbook.git', spaces: 0 };

let server: Server | null = null;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

async function toolWith(opts: { mayManage?: boolean; connected?: boolean; scope?: 'read' | 'write' } = {}) {
  const asked: CreateSpaceRequest[] = [];
  const user = { id: 'u-ada', email: 'ada@example.com', name: 'Ada' };
  const router = express.Router();
  registerSpacesTools(
    new ToolRegistry(),
    router,
    (req, _res, next) => {
      req.toolAuth = { source: 'external', userId: user.id, scope: opts.scope ?? 'write' } as never;
      next();
    },
    createToolHandlerFactory((async () => ({ user, scope: 'write', source: 'external' }) as ToolContext) as never),
    {
      spaces: {
        create: async (request) => {
          asked.push(request);
          return { name: request.name, app: request.app, mirror: request.mirror ? { url: request.mirror.url } : null } as SpaceSummary;
        },
        repositoryChoices: async () => ({ connected: opts.connected !== false, repositories: opts.connected === false ? [] : [KB_REPO] }),
      },
      mayManage: async () => opts.mayManage !== false,
      kbDirName: 'knowledge-base',
      publicFrontendUrl: `${APP}/`,
    },
  );
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  const listening = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  server = listening;
  const call = async (body: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${(listening.address() as AddressInfo).port}/api/agent/tools/create_space`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { call, asked };
}

describe('create_space', () => {
  it('makes an empty space for the person, and says where it is', async () => {
    const { call, asked } = await toolWith();
    const made = await call({ name: 'Field Skills', app: 'skills' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toEqual({ name: 'Field Skills', path: 'knowledge-base/Field Skills', app: 'skills', repository: null, url: `${APP}/skills-and-tools/Field%20Skills` });
    expect(asked).toEqual([{ name: 'Field Skills', app: 'skills', createdBy: 'u-ada', creatorEmail: 'ada@example.com' }]);
  });

  it('makes one from a connected repository, named in any case, with the folder, branch and direction asked for', async () => {
    const { call, asked } = await toolWith();
    const made = await call({ name: 'Handbook', app: 'knowledge', repository: 'acme/handbook', folder: 'docs/team', repositoryBranch: 'live', syncDirection: 'both' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ repository: KB_REPO.url, url: `${APP}/knowledge/Handbook` });
    expect(asked[0]!.mirror).toEqual({ url: KB_REPO.url, folder: 'docs/team', branch: 'live', syncDirection: 'both' });
  });

  it('refuses a repository the connection does not reach, with those it does and where a person goes on', async () => {
    const { call, asked } = await toolWith();
    const refused = await call({ name: 'Other', app: 'knowledge', repository: 'acme/secret' });
    expect(refused.status).toBe(404);
    expect(refused.body).toMatchObject({ kind: 'repository-not-connected', repositories: ['Acme/Handbook'] });
    expect(refused.body.error).toContain(`${APP}/deployment#github`);
    expect(asked).toEqual([]);

    await new Promise<void>((resolve) => server!.close(() => resolve()));
    const without = await toolWith({ connected: false });
    expect((await without.call({ name: 'Other', app: 'knowledge', repository: 'acme/handbook' })).body.error).toContain('no GitHub connection');
  });

  it('refuses a person without the role, a read-only connection, an access token, and repository settings with no repository', async () => {
    const outsider = await toolWith({ mayManage: false });
    expect((await outsider.call({ name: 'Mine', app: 'knowledge' })).body).toMatchObject({ kind: 'space-role-missing' });
    expect(outsider.asked).toEqual([]);
    await new Promise<void>((resolve) => server!.close(() => resolve()));

    const reader = await toolWith({ scope: 'read' });
    expect((await reader.call({ name: 'Mine', app: 'knowledge' })).status).toBe(403);
    await new Promise<void>((resolve) => server!.close(() => resolve()));

    const { call, asked } = await toolWith();
    expect((await call({ name: 'Mine', app: 'knowledge', repository: 'acme/handbook', token: 'x' })).status).toBe(400);
    expect((await call({ name: 'Mine', app: 'knowledge', folder: 'docs' })).body).toMatchObject({ kind: 'space-request-invalid' });
    expect(asked).toEqual([]);
  });
});
