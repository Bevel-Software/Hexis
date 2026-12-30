import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import { capturingLogger } from '../../../__tests__/capturing-logger.js';
import { setLogger } from '../../../shared/logging.js';
import type { IAccessControl } from '../../access/index.js';
import type { AuthService } from '../../auth/index.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { VersionControlEventBus, createVersionControlRoutes } from '../index.js';

/**
 * A version-control route that fails on something of ours: the caller hears a
 * fixed sentence, and the server keeps no word of the error either, whether
 * the failure is the answer or, for an apply, comes after the 202.
 */

const databaseError = () => new Error('Failed query: select "branch" from "locks"\nparams: jane.doe@example.com');

let server: Server | null = null;
let restore: (() => void) | null = null;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = null;
  restore?.();
  restore = null;
});

async function serve(versionControl: Partial<IVersionControlService>, workspaces: Record<string, unknown> = {}) {
  const { logger, lines } = capturingLogger();
  const previous = setLogger(logger);
  restore = () => void setLogger(previous);
  const events = new VersionControlEventBus();
  const emit = vi.spyOn(events, 'emit');
  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    req.userId = 'u1';
    next();
  });
  app.use(
    '/api',
    createVersionControlRoutes(
      versionControl as IVersionControlService,
      workspaces as unknown as WorkspaceService,
      { getUserById: async () => ({ id: 'u1', email: 'alice@example.com', name: 'Alice' }) } as unknown as AuthService,
      events,
      {} as unknown as IAccessControl,
      'knowledge-base',
    ),
  );
  server = await new Promise<Server>((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  return { api: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`, lines, emit };
}

describe('version-control routes: an unexpected failure', () => {
  it('answers a fixed sentence with the id of its log line, and neither quotes the error', async () => {
    const { api, lines } = await serve({ listChangeRequests: async () => Promise.reject(databaseError()) });
    const res = await fetch(`${api}/workflow/change-requests`);
    expect(res.status).toBe(500);
    const body = (await res.json()) as { requestId: string };
    expect(body).toEqual({ error: 'Internal server error', requestId: expect.any(String) });
    expect(lines).toMatchObject([
      { message: 'Internal server error', fields: { requestId: body.requestId, route: 'GET /api/workflow/change-requests' } },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/Failed query|select|jane\.doe/);
  });

  it('an apply that fails after its 202 is reported and logged without the error', async () => {
    const recordApplyFailure = vi.fn(async () => {});
    const { api, lines, emit } = await serve(
      { beginApplyAttempt: () => 1 as never, endApplyAttempt: () => {}, recordApplyFailure: recordApplyFailure as never },
      { getOrCreateForUser: async () => Promise.reject(databaseError()) },
    );
    expect((await fetch(`${api}/workflow/change-requests/7/merge`, { method: 'POST' })).status).toBe(202);
    await vi.waitFor(() => expect(recordApplyFailure).toHaveBeenCalled());
    expect(recordApplyFailure).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ reason: 'Internal server error', kind: 'error' }),
      expect.objectContaining({ id: 'u1' }),
      1,
    );
    expect(lines.filter((l) => l.level === 'error')).toMatchObject([
      { message: 'Applying a change request failed', fields: { route: 'POST /api/workflow/change-requests/:number/merge' } },
    ]);
    expect(JSON.stringify([lines, emit.mock.calls])).not.toMatch(/Failed query|select|jane\.doe/);
  });
});
