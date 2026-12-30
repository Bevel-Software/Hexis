import type { Server as HttpServer } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createToolHandlerFactory } from '../tool-handler.js';
import { ToolError, type ToolContext } from '../tool.contract.js';
import type { ToolAuth } from '../../tool-auth/index.js';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger } from '../../../shared/logger.contract.js';
import { capturingLogger, type CapturedLine } from '../../../__tests__/capturing-logger.js';

/**
 * A tool that fails on something the caller did not cause answers a fixed
 * sentence, never the error's message: a database driver's quotes the failed
 * query and its parameters. The log line under the answer's id does not
 * quote them either.
 */

let server: HttpServer | undefined;
let restoreLogger: ILogger | null = null;

afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  if (restoreLogger) setLogger(restoreLogger);
  restoreLogger = null;
});

async function mount(tool: string, fails: () => Error, first?: string): Promise<{ base: string; logged: CapturedLine[] }> {
  const { logger, lines: logged } = capturingLogger();
  restoreLogger = setLogger(logger);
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
      if (first === undefined) throw fails();
      return (async function* () {
        yield first;
        throw fails();
      })();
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
  const databaseError = () => new Error('Failed query: select * from "nodes" where "path" = $1\nparams: jane.doe@example.com/notes.md');

  it('answers a fixed sentence with an id, and neither it nor its log line quotes the error', async () => {
    const { base, logged } = await mount('fails_on_the_database', databaseError);

    const res = await call(base, 'fails_on_the_database');
    const text = await res.text();

    expect(res.status).toBe(500);
    const body = JSON.parse(text) as { requestId: string };
    expect(body).toEqual({ error: 'Could not run the tool', requestId: expect.any(String) });
    expect(logged.filter((l) => l.level === 'error')).toMatchObject([
      { message: 'Could not run the tool', fields: { requestId: body.requestId, route: 'POST /api/agent/tools/fails_on_the_database', failure: { error: 'Error', frames: expect.any(Array) } } },
    ]);
    expect(text + JSON.stringify(logged)).not.toMatch(/Failed query|select|jane\.doe/);
  });

  it('a stream that fails, a refusal with a status included, is ended and logged without the words', async () => {
    for (const fails of [databaseError, () => new ToolError('jane.doe@example.com is editing it.', 409)]) {
      const { base, logged } = await mount('fails_midway', fails, 'first');
      const res = await call(base, 'fails_midway');
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('data: "first"\n\n');
      expect(logged.filter((l) => l.level === 'error')).toMatchObject([{ message: 'Could not run the tool' }]);
      expect(JSON.stringify(logged)).not.toMatch(/Failed query|select|jane\.doe|editing it/);
      await new Promise<void>((r) => server!.close(() => r()));
      server = undefined;
      setLogger(restoreLogger!);
    }
  });

  it('keeps the status and message of a refusal written for the caller', async () => {
    const { base } = await mount('refuses', () => new ToolError('That file is being edited.', 409));
    const res = await call(base, 'refuses');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('That file is being edited.');
  });
});
