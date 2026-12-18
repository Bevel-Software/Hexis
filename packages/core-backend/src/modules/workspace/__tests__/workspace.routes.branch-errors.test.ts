import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { NodeFs } from '../../kb-fs/node-fs.js';
import type { FileTreeEntry, IVersionControlService } from '@bevel-software/platform-shared';
import type { IAccessControl } from '../../access/access-control.interface.js';
import type { VersionControlEventBus } from '../../version-control/event-bus.js';
import type { AuthService } from '../../auth/auth.service.js';
import type { IAdminAccessService } from '../../admin/admin.interface.js';
import type { ICreatorAccess } from '../../access-model/creator.js';
import type { WorkspaceService } from '../workspace.service.js';
import { createWorkspaceRoutes } from '../workspace.routes.js';
import { BranchNotFoundError, RemoteBranchGoneError } from '../../../shared/domain-errors.js';

const USER = { id: 'user-1', email: 'alice@example.com', name: 'Alice' };

const stubCreatorAccess: ICreatorAccess = { grantForCreate: async () => {} };

const emptyTree: FileTreeEntry = { name: 'knowledge-base', relativePath: '', type: 'directory', children: [] };

/**
 * `GET /api/workspace` is where a browser learns that the branch in its URL
 * cannot be opened, and the status it answers is the whole of what the file
 * page has to go on. The two refusals must stay apart on the wire: 404
 * `branch-not-found` for a name the platform never knew, 410
 * `remote-branch-gone` for one it did.
 */
async function makeHarness(
  getOrCreateForBranch: (branch: string) => Promise<unknown>,
): Promise<{
  server: Server;
  baseUrl: string;
  listFiles: ReturnType<typeof vi.fn>;
  checkOut: ReturnType<typeof vi.fn>;
}> {
  const listFiles = vi.fn(async () => emptyTree);
  const checkOut = vi.fn(getOrCreateForBranch);
  const workspaceService = {
    getOrCreateForBranch: checkOut,
    // Opening a branch to read it answers as `getOrCreateForBranch` does for one it must check out.
    openForReading: vi.fn(getOrCreateForBranch),
    listFiles,
  } as unknown as WorkspaceService;

  const accessControl = {
    canReadBatch: async (_w: string, _u: string, paths: string[]) =>
      new Map(paths.map((p) => [p, true])),
  } as unknown as IAccessControl;

  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    (req as express.Request & { userId?: string }).userId = USER.id;
    next();
  });
  app.use('/api', createWorkspaceRoutes(
    workspaceService,
    { getUserById: vi.fn(async () => USER) } as unknown as AuthService,
    {} as unknown as IVersionControlService,
    { emit: vi.fn() } as unknown as VersionControlEventBus,
    accessControl,
    testKbContext(),
    stubCreatorAccess,
    { isAdmin: async () => false } as unknown as IAdminAccessService,
    new NodeFs(),
  ));

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}`, listFiles, checkOut };
}

describe('GET /api/workspace — a branch that cannot be opened', () => {
  let server: Server | null = null;
  afterEach(async () => {
    if (server) {
      const s = server;
      // fetch's pooled keep-alive socket keeps the server open until the 5s
      // keepAliveTimeout fires; drop the idle connections so teardown is
      // immediate instead of costing five seconds a test.
      s.closeAllConnections();
      await new Promise<void>((resolve, reject) => s.close((err) => (err ? reject(err) : resolve())));
    }
    server = null;
  });

  const get = async (
    branch: string,
    bootstrap: (branch: string) => Promise<unknown>,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const h = await makeHarness(bootstrap);
    server = h.server;
    const res = await fetch(`${h.baseUrl}/api/workspace?branch=${encodeURIComponent(branch)}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it('answers 404 and names the branch when the platform has never heard of it', async () => {
    const { status, body } = await get('nobody/never-made-this', async (branch) => {
      throw new BranchNotFoundError(branch);
    });

    expect(status).toBe(404);
    expect(body).toEqual({
      kind: 'branch-not-found',
      branch: 'nobody/never-made-this',
      error: `There is no branch named nobody/never-made-this. A branch belongs to the repository of a space: when several spaces could hold it, name the space (\`space\`) or a file in it.`,
    });
  });

  it('keeps answering 410 for a branch that was deleted on the host', async () => {
    const { status, body } = await get('alice/draft', async (branch) => {
      throw new RemoteBranchGoneError(branch);
    });

    expect(status).toBe(410);
    expect(body).toMatchObject({ kind: 'remote-branch-gone', branch: 'alice/draft' });
    expect(body.error).toContain('no longer exists on the remote');
  });

  it('answers 200 with the workspace for a branch that exists', async () => {
    const { status, body } = await get('alice/draft', async (branch) => ({
      id: encodeURIComponent(branch),
      name: branch,
      absolutePath: '/tmp/ws',
      createdAt: new Date(0).toISOString(),
      kbDirName: 'knowledge-base',
    }));

    expect(status).toBe(200);
    expect(body).toMatchObject({ workspace: { id: 'alice%2Fdraft' }, fileTree: emptyTree });
  });

  it('leaves the file tree out, unbuilt, for a caller that asks for none', async () => {
    const h = await makeHarness(async (branch) => ({ id: encodeURIComponent(branch), kbDirName: 'knowledge-base' }));
    server = h.server;

    const res = await fetch(`${h.baseUrl}/api/workspace?branch=alice%2Fdraft&tree=0`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ workspace: { id: 'alice%2Fdraft', kbDirName: 'knowledge-base' } });
    expect(h.listFiles).not.toHaveBeenCalled();
    // Opened for reading: no checkout is made for a caller that only reads.
    expect(h.checkOut).not.toHaveBeenCalled();
  });

  it('refuses a branch it has never heard of the same way when no tree is asked for', async () => {
    const h = await makeHarness(async (branch) => {
      throw new BranchNotFoundError(branch);
    });
    server = h.server;

    const res = await fetch(`${h.baseUrl}/api/workspace?branch=nobody%2Fnever-made-this&tree=0`);

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ kind: 'branch-not-found', branch: 'nobody/never-made-this' });
  });

  it('answers 500 — not 404 — when the remote is merely unreachable', async () => {
    const { status, body } = await get('alice/draft', async () => {
      throw new Error('Failed to clone process map: fatal: Could not resolve host: github.com');
    });

    expect(status).toBe(500);
    expect(body.kind).toBeUndefined();
  });
});
