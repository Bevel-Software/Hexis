import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { capturingLogger, type CapturedLine } from '../../../__tests__/capturing-logger.js';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import type { IAccessControl } from '../../access/index.js';
import type { VersionControlEventBus } from '../../version-control/index.js';
import type { AuthService } from '../../auth/index.js';
import type { IAdminAccessService } from '../../admin/index.js';
import type { ICreatorAccess } from '../../access-model/index.js';
import type { WorkspaceService } from '../workspace.service.js';
import { createWorkspaceRoutes } from '../workspace.routes.js';
import { BranchNotFoundError } from '../../../shared/domain-errors.js';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger } from '../../../shared/logger.contract.js';

/**
 * A failure the caller did not cause is answered as a fixed sentence naming
 * what could not be done. The error's own message never reaches the caller:
 * a database driver's quotes the failed statement and its parameters, which
 * can hold personal data (on 2026-12-29 an upload's 500 carried a whole
 * `insert into "nodes"` and its file names). The log line, found by the id the
 * answer carries, names the kind of failure and the route, and quotes it no more.
 */

const USER = { id: 'user-1', email: 'alice@example.com', name: 'Alice' };
const SQL = 'insert into "nodes" ("path", "owner") values ($1, $2)';
const PARAM = 'payroll/jane.doe@example.com-salary.md';

function databaseError(): Error {
  return new Error(`Failed query: ${SQL}\nparams: ${PARAM},jane.doe@example.com`, {
    cause: Object.assign(new Error(`Key (path)=(${PARAM}) already exists`), { code: '23505' }),
  });
}

let server: Server | null = null;
let restoreLogger: ILogger | null = null;

afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = null;
  if (restoreLogger) setLogger(restoreLogger);
  restoreLogger = null;
});

async function mount(workspaceService: Partial<Record<keyof WorkspaceService, unknown>>): Promise<{ baseUrl: string; logged: CapturedLine[] }> {
  const { logger, lines: logged } = capturingLogger();
  restoreLogger = setLogger(logger);
  const accessControl = {
    canRead: async () => true,
    canReadBatch: async (_w: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  } as unknown as IAccessControl;
  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    (req as express.Request & { userId?: string }).userId = USER.id;
    next();
  });
  app.use(
    '/api',
    createWorkspaceRoutes(
      workspaceService as unknown as WorkspaceService,
      { getUserById: vi.fn(async () => USER) } as unknown as AuthService,
      {} as unknown as IVersionControlService,
      { emit: vi.fn() } as unknown as VersionControlEventBus,
      accessControl,
      testKbContext(),
      { grantForCreate: async () => {} } satisfies ICreatorAccess,
      { isAdmin: async () => false } as unknown as IAdminAccessService,
      realDisk(),
    ),
  );
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, logged };
}

/** Asserts the fixed answer, and its one log line on `route`: neither quotes the database error. */
async function expectFixed(res: Response, logged: CapturedLine[], sentence: string, route: string): Promise<void> {
  const text = await res.text();
  expect(res.status, sentence).toBe(500);
  const body = JSON.parse(text) as { requestId: string };
  expect(body, sentence).toEqual({ error: sentence, requestId: expect.any(String) });
  const line = logged.filter((l) => l.fields.requestId === body.requestId);
  expect(line, sentence).toMatchObject([
    { level: 'error', message: sentence, fields: { route, failure: { error: 'Error', cause: { error: 'Error', code: '23505' } } } },
  ]);
  for (const kept of [text, JSON.stringify(line)]) {
    expect(kept, sentence).not.toContain('insert into');
    expect(kept, sentence).not.toContain('jane.doe');
  }
}

describe('workspace routes: an unexpected failure', () => {
  it('answers a fixed sentence with an id, and logs no word of the database error', async () => {
    const fail = vi.fn(async () => Promise.reject(databaseError()));
    const { baseUrl, logged } = await mount({ listFiles: fail, openForReading: fail, deleteWorkspace: fail, readAllKbFiles: fail, readFile: fail });
    const api = `${baseUrl}/api/workspace`;

    await expectFixed(await fetch(`${api}/main/files`), logged, 'Could not list the files', 'GET /api/workspace/:id/files');
    await expectFixed(await fetch(`${api}?branch=main`), logged, 'Could not open the workspace', 'GET /api/workspace');
    await expectFixed(await fetch(`${api}/main`, { method: 'DELETE' }), logged, 'Could not delete the workspace', 'DELETE /api/workspace/:id');
    await expectFixed(await fetch(`${api}/main/kb-files`), logged, 'Could not read the knowledge base files', 'GET /api/workspace/:id/kb-files');
    await expectFixed(
      await fetch(`${api}/main/file?path=${encodeURIComponent(PARAM)}`),
      logged,
      "Couldn't read the file.",
      'GET /api/workspace/:id/file',
    );
    // One line each, and no other.
    expect(logged).toHaveLength(5);
  });

  it('keeps the status and message of an error written for the caller', async () => {
    const { baseUrl, logged } = await mount({
      listFiles: vi.fn(async () =>
        Promise.reject(Object.assign(new Error('The folder is too large to list.'), { status: 413 })),
      ),
      openForReading: vi.fn(async () => Promise.reject(new BranchNotFoundError('gone-branch'))),
    });

    const listing = await fetch(`${baseUrl}/api/workspace/main/files`);
    expect(listing.status).toBe(413);
    expect(await listing.json()).toEqual({ error: 'The folder is too large to list.' });

    const opening = await fetch(`${baseUrl}/api/workspace?branch=gone-branch`);
    expect(opening.status).toBe(404);
    expect(((await opening.json()) as { kind?: string }).kind).toBe('branch-not-found');
    expect(logged).toEqual([]);
  });
});
