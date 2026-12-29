import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { NodeFs } from '../../kb-fs/node-fs.js';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import type { IAccessControl } from '../../access/access-control.interface.js';
import type { VersionControlEventBus } from '../../version-control/event-bus.js';
import type { AuthService } from '../../auth/auth.service.js';
import type { IAdminAccessService } from '../../admin/admin.interface.js';
import type { ICreatorAccess } from '../../access-model/creator.js';
import type { WorkspaceService } from '../workspace.service.js';
import { createWorkspaceRoutes } from '../workspace.routes.js';
import { BranchNotFoundError } from '../../../shared/domain-errors.js';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger, LogFields } from '../../../shared/logger.contract.js';

/**
 * A failure the caller did not cause is answered as a fixed sentence naming
 * what could not be done. The error's own message never reaches the caller:
 * a database driver's quotes the failed statement and its parameters, which
 * can hold personal data (on 2026-12-29 an upload's 500 carried a whole
 * `insert into "nodes"` and its file names). The error goes to the log.
 */

const USER = { id: 'user-1', email: 'alice@example.com', name: 'Alice' };
const SQL = 'insert into "nodes" ("path", "owner") values ($1, $2)';
const PARAM = 'payroll/jane.doe@example.com-salary.md';

function databaseError(): Error {
  return new Error(`Failed query: ${SQL}\nparams: ${PARAM},jane.doe@example.com`, {
    cause: new Error('duplicate key value violates unique constraint "nodes_path_key"'),
  });
}

interface Logged {
  message: string;
  fields?: LogFields;
}

function capturingLogger(lines: Logged[]): ILogger {
  const self: ILogger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (message, fields) => void lines.push({ message, ...(fields ? { fields } : {}) }),
    child: () => self,
  };
  return self;
}

let server: Server | null = null;
let restoreLogger: ILogger | null = null;

afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = null;
  if (restoreLogger) setLogger(restoreLogger);
  restoreLogger = null;
});

async function mount(workspaceService: Partial<Record<keyof WorkspaceService, unknown>>): Promise<{ baseUrl: string; logged: Logged[] }> {
  const logged: Logged[] = [];
  restoreLogger = setLogger(capturingLogger(logged));
  const accessControl = {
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
      new NodeFs(),
    ),
  );
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, logged };
}

async function answerOf(res: Response): Promise<{ status: number; text: string }> {
  return { status: res.status, text: await res.text() };
}

describe('workspace routes: an unexpected failure', () => {
  it('answers the file listing with a fixed sentence, and logs the database error whole', async () => {
    const failure = databaseError();
    const { baseUrl, logged } = await mount({ listFiles: vi.fn(async () => Promise.reject(failure)) });

    const { status, text } = await answerOf(await fetch(`${baseUrl}/api/workspace/main/files`));

    expect(status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: 'Could not list the files' });
    expect(text).not.toContain('insert into');
    expect(text).not.toContain(PARAM);
    expect(text).not.toContain('jane.doe');
    // The operator still has the error itself, its cause with it.
    expect(logged).toEqual([{ message: 'Could not list the files', fields: { err: failure } }]);
  });

  it('answers GET /workspace, DELETE /workspace/:id and the knowledge-base files the same way', async () => {
    const failures = { open: databaseError(), remove: databaseError(), kbFiles: databaseError() };
    const { baseUrl, logged } = await mount({
      openForReading: vi.fn(async () => Promise.reject(failures.open)),
      deleteWorkspace: vi.fn(async () => Promise.reject(failures.remove)),
      readAllKbFiles: vi.fn(async () => Promise.reject(failures.kbFiles)),
    });

    const answers = [
      [await answerOf(await fetch(`${baseUrl}/api/workspace?branch=main`)), 'Could not open the workspace', failures.open],
      [await answerOf(await fetch(`${baseUrl}/api/workspace/main`, { method: 'DELETE' })), 'Could not delete the workspace', failures.remove],
      [await answerOf(await fetch(`${baseUrl}/api/workspace/main/kb-files`)), 'Could not read the knowledge base files', failures.kbFiles],
    ] as const;
    for (const [{ status, text }, sentence] of answers) {
      expect(status, sentence).toBe(500);
      expect(JSON.parse(text), sentence).toEqual({ error: sentence });
      expect(text, sentence).not.toContain(PARAM);
    }
    // Each route logs its own error whole, once.
    expect(logged).toEqual(answers.map(([, message, err]) => ({ message, fields: { err } })));
  });

  it('keeps the status and message of an error written for the caller', async () => {
    const { baseUrl, logged } = await mount({
      listFiles: vi.fn(async () =>
        Promise.reject(Object.assign(new Error('The folder is too large to list.'), { status: 413 })),
      ),
      openForReading: vi.fn(async () => Promise.reject(new BranchNotFoundError('gone-branch'))),
    });

    const listing = await answerOf(await fetch(`${baseUrl}/api/workspace/main/files`));
    expect(listing.status).toBe(413);
    expect(JSON.parse(listing.text)).toEqual({ error: 'The folder is too large to list.' });

    const opening = await fetch(`${baseUrl}/api/workspace?branch=gone-branch`);
    expect(opening.status).toBe(404);
    expect(((await opening.json()) as { kind?: string }).kind).toBe('branch-not-found');
    expect(logged).toEqual([]);
  });
});
