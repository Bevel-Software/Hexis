import type { Server as HttpServer } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createToolHandlerFactory } from '../tool-handler.js';
import { ToolError, type ToolContext } from '../tool.contract.js';
import type { ToolAuth } from '../../tool-auth/tool-auth.middleware.js';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger, LogFields } from '../../../shared/logger.contract.js';

/**
 * A tool that fails on something the caller did not cause answers a fixed
 * sentence naming the tool, never the error's message: a database driver's
 * quotes the failed query and its parameters. The error goes to the log.
 */

let server: HttpServer | undefined;
let restoreLogger: ILogger | null = null;

afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  if (restoreLogger) setLogger(restoreLogger);
  restoreLogger = null;
});

async function mount(tool: string, fails: () => Error): Promise<{ base: string; logged: Array<{ message: string; fields?: LogFields }> }> {
  const logged: Array<{ message: string; fields?: LogFields }> = [];
  const sink: ILogger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (message, fields) => void logged.push({ message, ...(fields ? { fields } : {}) }),
    child: () => sink,
  };
  restoreLogger = setLogger(sink);
  const toolHandler = createToolHandlerFactory(
    async (auth: ToolAuth, abortSignal: AbortSignal): Promise<ToolContext> =>
      ({ user: { id: 'u', email: 'e@x.io', name: 'N' }, scope: auth.scope, source: auth.source, abortSignal }) as unknown as ToolContext,
  );
  const app = express();
  app.use(express.json());
  app.post(
    `/api/agent/tools/${tool}`,
    (req, _res, next) => {
      req.toolAuth = { source: 'external', userId: 'u', scope: 'write' };
      next();
    },
    toolHandler(async () => {
      throw fails();
    }),
  );
  server = await new Promise<HttpServer>((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, logged };
}

const call = (base: string, tool: string) =>
  fetch(`${base}/api/agent/tools/${tool}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer k' },
    body: JSON.stringify({}),
  });

describe('a tool route: an unexpected failure', () => {
  it('answers a fixed sentence naming the tool, and logs the error whole', async () => {
    const failure = new Error('Failed query: select * from "nodes" where "path" = $1\nparams: jane.doe@example.com/notes.md');
    const { base, logged } = await mount('fails_on_the_database', () => failure);

    const res = await call(base, 'fails_on_the_database');
    const text = await res.text();

    expect(res.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: 'Could not run fails_on_the_database' });
    expect(text).not.toContain('select');
    expect(text).not.toContain('jane.doe');
    expect(logged).toEqual([{ message: 'Could not run fails_on_the_database', fields: { err: failure } }]);
  });

  it('keeps the status and message of a refusal written for the caller', async () => {
    const { base } = await mount('refuses', () => new ToolError('That file is being edited.', 409));
    const res = await call(base, 'refuses');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('That file is being edited.');
  });
});
