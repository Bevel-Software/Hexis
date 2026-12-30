import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { capturingLogger, type CapturedLine } from '../../__tests__/capturing-logger.js';
import { answerUnexpectedError, forCaller, uncaughtErrorHandler } from '../http-errors.js';

/**
 * A failure of ours: what the caller is told, and what is kept of it. The
 * caller gets a fixed sentence and an id; the log line under that id says
 * what kind of failure it was and where. Neither holds the error's words: a
 * database driver's message quotes the query and its values, and a log is
 * storage, where personal data is never kept unencrypted.
 */

const EMAIL = 'jane.doe@example.com';

class QueryError extends Error {
  readonly query = 'insert into "users" ("email") values ($1)';
  readonly params = [EMAIL];
}

/** A driver's error, with everything it is known to carry a value in. */
function databaseError(): Error {
  const cause = Object.assign(new Error(`duplicate key value: Key (email)=(${EMAIL}) already exists`), {
    code: '23505',
    detail: `Key (email)=(${EMAIL}) already exists.`,
  });
  return new QueryError(`Failed query: insert into "users"\nparams: ${EMAIL}\n    at ${EMAIL} (/x.ts:1:1)`, { cause });
}

let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
});

/** One request to a route that fails with `err`, after `before` had its turn with the response. */
async function failing(err: unknown, before: (res: express.Response) => void = () => {}): Promise<{ status: number; text: string; lines: CapturedLine[] }> {
  const { logger, lines } = capturingLogger();
  const app = express();
  const router = express.Router();
  router.get('/people/:email', (_req, res) => {
    before(res);
    answerUnexpectedError(res, logger, err, 'Could not read the person');
  });
  app.use('/api', router);
  server = await new Promise<Server>((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/people/${encodeURIComponent(EMAIL)}?q=${EMAIL}`);
  return { status: res.status, text: await res.text(), lines };
}

describe('answerUnexpectedError', () => {
  it('answers the fixed sentence with an id, and logs the kind of failure under that id with no word of the error', async () => {
    const { status, text, lines } = await failing(databaseError());

    expect(status).toBe(500);
    const body = JSON.parse(text) as { requestId: string };
    expect(body).toEqual({ error: 'Could not read the person', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(lines).toEqual([
      {
        level: 'error',
        message: 'Could not read the person',
        fields: {
          requestId: body.requestId,
          // The route as declared: the path asked for names the person.
          route: 'GET /api/people/:email',
          failure: {
            error: 'QueryError',
            frames: expect.any(Array),
            cause: { error: 'Error', code: '23505', frames: expect.any(Array) },
          },
        },
      },
    ]);
    const logged = JSON.stringify(lines);
    expect(logged).not.toContain('jane.doe');
    expect(logged).not.toContain('insert into');
    // The frames are this suite's own, not the frame-shaped line in the message.
    const { frames } = lines[0]!.fields.failure as { frames: string[] };
    expect(frames[0]).toMatch(/^at databaseError \(.*http-errors\.unexpected\.test\.ts:\d+:\d+\)$/);
  });

  it('logs no frames of a stack that does not open with the message, for where the old message ends is not known', async () => {
    const reworded = new Error(`about ${EMAIL}\n    at ${EMAIL} (/x.ts:1:1)`);
    // Read once, as a debugger or an earlier log line would: from here on the stack keeps the old message.
    expect(reworded.stack).toContain(EMAIL);
    reworded.message = 'reworded';
    const { lines } = await failing(reworded);
    expect(lines[0]!.fields.failure).toEqual({ error: 'Error' });
  });

  it('describes what cannot be read or is no error at all, and still answers', async () => {
    const hostile = Object.defineProperties(new Error('x'), {
      code: { get: () => { throw new Error('no'); } },
      name: { value: EMAIL },
    });
    Object.defineProperty(hostile, 'cause', { value: hostile });
    const looping = await failing(hostile);
    expect(looping.status).toBe(500);
    expect(looping.lines[0]!.fields.failure).toMatchObject({ error: 'Error', cause: { error: 'Error' } });
    expect(JSON.stringify(looping.lines)).not.toContain('jane.doe');
    await new Promise<void>((r) => server!.close(() => r()));

    const refusing = new Proxy({}, { get: () => { throw new Error(EMAIL); }, getPrototypeOf: () => { throw new Error(EMAIL); } });
    for (const thrown of [EMAIL, undefined, null, refusing]) {
      const { status, lines } = await failing(thrown);
      expect(status).toBe(500);
      expect(lines[0]!.fields.failure).toEqual({ error: typeof thrown });
      await new Promise<void>((r) => server!.close(() => r()));
    }
    server = undefined;
  });

  it('answers the sentence of an error marked for the caller, whose cause stays out of the answer and the log', async () => {
    const { status, text, lines } = await failing(forCaller(new Error('The person is gone, but their page stayed.', { cause: databaseError() })));
    expect(status).toBe(500);
    expect(JSON.parse(text)).toMatchObject({ error: 'The person is gone, but their page stayed.' });
    expect(lines[0]).toMatchObject({ message: 'Could not read the person', fields: { failure: { cause: { error: 'QueryError' } } } });
    expect(text + JSON.stringify(lines)).not.toContain('jane.doe');
  });

  it('is what a failure no route caught is answered with; a 4xx stays its own, and a begun answer is cut', async () => {
    const { logger, lines } = capturingLogger();
    const app = express();
    app.set('env', 'test');
    app.use(express.json());
    app.post('/api/uncaught', async () => Promise.reject(databaseError()));
    app.get('/api/midway', async (_req, res) => {
      res.write('begun');
      throw databaseError();
    });
    app.use(uncaughtErrorHandler(logger));
    server = await new Promise<Server>((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const post = (body: string) => fetch(`${base}/uncaught`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });

    expect((await post('{')).status).toBe(400);
    expect(lines).toEqual([]);

    const res = await post('{}');
    expect(res.status).toBe(500);
    const body = (await res.json()) as { requestId: string };
    expect(body).toEqual({ error: 'Internal server error', requestId: expect.any(String) });
    expect(lines).toMatchObject([{ fields: { requestId: body.requestId, failure: { error: 'QueryError' } } }]);

    await expect(fetch(`${base}/midway`).then((r) => r.text())).rejects.toThrow();
    expect(lines).toHaveLength(2);
    expect(JSON.stringify(lines)).not.toMatch(/insert into|jane\.doe/);
  });

  it('the server mounts that handler last, after an overlay\'s routes', () => {
    const source = readFileSync(new URL('../../core/create-core-server.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/\n {2}app\.use\(uncaughtErrorHandler\(logger\('server'\)\)\);\n {2}return app;\n\}/);
  });

  it('once the answer has begun, ends it and still logs', async () => {
    const { status, text, lines } = await failing(databaseError(), (res) => void res.write('begun'));
    expect({ status, text }).toEqual({ status: 200, text: 'begun' });
    expect(lines).toHaveLength(1);
  });
});
