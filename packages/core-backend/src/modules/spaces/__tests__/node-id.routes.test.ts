import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeIdRoutes } from '../node-id.routes.js';
import type { SpaceView } from '../space-paths.js';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

const space = (over: Partial<SpaceView> & { id: string }): SpaceView => ({
  app: 'knowledge',
  name: over.id,
  kind: 'space',
  repositoryKey: 'primary',
  folder: '',
  formerNames: [],
  ...over,
});

const SPACES = [
  space({ id: 'kb', name: 'KnowledgeBase', folder: 'KnowledgeBase' }),
  space({ id: 'handbook', name: 'Team Handbook', repositoryKey: 'team-handbook' }),
  space({ id: 'notes', name: 'Notes', repositoryKey: null }),
];

/** The files the nodes hold: space, path inside it, and the id the file declares. */
const FILES = [
  { spaceId: 'kb', path: 'Team/Plan.md', publicId: 'team-plan' },
  { spaceId: 'kb', path: 'Team/Secret.md', publicId: 'secret-plan' },
  { spaceId: 'kb', path: 'Team/logo.png', publicId: null },
  { spaceId: 'handbook', path: 'Welcome.md', publicId: 'welcome' },
  { spaceId: 'notes', path: 'Mine.md', publicId: 'mine' },
];

async function harness(opts: { signedIn?: boolean } = {}) {
  const app = express();
  app.use((req, _res, next) => {
    if (opts.signedIn !== false) req.userEmail = 'mira@example.com';
    next();
  });
  app.use(
    '/api',
    createNodeIdRoutes({
      nodes: {
        byPublicId: async (id) => (FILES.find((f) => f.publicId === id) ?? null) as never,
        byPath: async (spaceId, path) => (FILES.find((f) => f.spaceId === spaceId && f.path === path) ?? null) as never,
      },
      spaces: {
        byId: (id) => SPACES.find((s) => s.id === id) ?? null,
        spaceHolding: (key, path) =>
          SPACES.find((s) => s.repositoryKey === key && (s.folder === '' || path === s.folder || path.startsWith(`${s.folder}/`))) ?? null,
      },
      kbDirName: () => 'knowledge-base',
      canRead: async (_ws, _email, path) => !path.includes('Secret'),
    }),
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workspace`;
  return async (path: string) => {
    const res = await fetch(`${base}/${path}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
}

describe('the file an id names, and the id a file declares', () => {
  it('answers the workspace path of the file with an id, on a branch of its repository', async () => {
    const get = await harness();
    expect(await get('~primary~main/resolve-id/team-plan')).toEqual({ status: 200, body: { workspacePath: 'knowledge-base/KnowledgeBase/Team/Plan.md' } });
    // A draft of the same repository: the file is where it is on the default branch.
    expect((await get(`${encodeURIComponent('~primary~ali/fix')}/resolve-id/team-plan`)).status).toBe(200);
    // A space that is the whole of another repository.
    expect(await get(`${encodeURIComponent('~team-handbook~main')}/resolve-id/welcome`)).toEqual({
      status: 200,
      body: { workspacePath: 'knowledge-base/Welcome.md' },
    });
  });

  it('answers not found for a branch of another repository, where the path would mean another file', async () => {
    const get = await harness();
    expect((await get('~primary~main/resolve-id/welcome')).status).toBe(404);
    expect((await get(`${encodeURIComponent('~team-handbook~main')}/resolve-id/team-plan`)).status).toBe(404);
  });

  it('answers the id of the file at a path, and not found for a file that declares none', async () => {
    const get = await harness();
    const at = (path: string, branch = '~primary~main') => get(`${encodeURIComponent(branch)}/resolve-path?path=${encodeURIComponent(path)}`);
    expect(await at('knowledge-base/KnowledgeBase/Team/Plan.md')).toEqual({ status: 200, body: { id: 'team-plan' } });
    expect(await at('knowledge-base/Welcome.md', '~team-handbook~main')).toEqual({ status: 200, body: { id: 'welcome' } });
    expect((await at('knowledge-base/KnowledgeBase/Team/logo.png')).status).toBe(404);
    expect((await at('knowledge-base/KnowledgeBase/Team/Nope.md')).status).toBe(404);
    // In no space, outside the repository folder, or with no path at all.
    expect((await at('knowledge-base/roles.yaml')).status).toBe(404);
    expect((await at('elsewhere/KnowledgeBase/Team/Plan.md')).status).toBe(404);
    expect((await get('~primary~main/resolve-path')).status).toBe(404);
  });

  it('says the same of a file the person may not read as of one that is not there', async () => {
    const get = await harness();
    expect(await get('~primary~main/resolve-id/secret-plan')).toEqual({ status: 404, body: { error: 'Not found' } });
    expect(await get(`main/resolve-path?path=${encodeURIComponent('knowledge-base/KnowledgeBase/Team/Secret.md')}`)).toEqual({
      status: 404,
      body: { error: 'Not found' },
    });
    expect(await get('~primary~main/resolve-id/no-such-id')).toEqual({ status: 404, body: { error: 'Not found' } });
  });

  it('answers nothing for a space with no repository, and 401 to nobody', async () => {
    expect((await (await harness())('main/resolve-id/mine')).status).toBe(404);
    expect((await (await harness({ signedIn: false }))('main/resolve-id/team-plan')).status).toBe(401);
  });
});
