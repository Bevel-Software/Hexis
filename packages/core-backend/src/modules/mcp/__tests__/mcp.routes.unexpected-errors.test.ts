import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeMountedRoutes, mountMcpRoutes } from './mcp-routes-harness.js';
import { TokenNotFoundError } from '../../tool-auth/index.js';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger } from '../../../shared/logger.contract.js';
import { capturingLogger, type CapturedLine } from '../../../__tests__/capturing-logger.js';

/**
 * The external API key routes answer a failure the caller did not cause as a
 * fixed sentence. The error's message never reaches the caller: a database
 * driver's quotes the failed statement and its parameters. The log line under
 * the answer's id does not quote them either.
 */

const SQL = 'delete from "external_api_keys" where "id" = $1 and "user_id" = $2';
const PARAM = 'jane.doe@example.com';

function databaseError(): Error {
  return new Error(`Failed query: ${SQL}\nparams: tok-1,${PARAM}`, {
    cause: new Error('connection terminated unexpectedly'),
  });
}

let restoreLogger: ILogger | null = null;

afterEach(async () => {
  await closeMountedRoutes();
  if (restoreLogger) setLogger(restoreLogger);
  restoreLogger = null;
  vi.restoreAllMocks();
});

function captureLogs(): CapturedLine[] {
  const { logger, lines } = capturingLogger();
  restoreLogger = setLogger(logger);
  return lines;
}

describe('external API key routes: an unexpected failure', () => {
  it('answers each route with a fixed sentence and an id, and neither it nor its log line holds the query or its parameters', async () => {
    const logged = captureLogs();
    const fail = vi.fn(async () => Promise.reject(databaseError()));
    const baseUrl = await mountMcpRoutes({ externalApiKeyService: { mint: fail, revoke: fail, remove: fail, listForUser: fail } });
    const keys = `${baseUrl}/api/mcp/external-api-keys`;

    const calls = [
      [await fetch(keys), "Couldn't load external API keys.", 'GET /api/mcp/external-api-keys'],
      [
        await fetch(keys, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'laptop' }) }),
        'Could not create the external API key',
        'POST /api/mcp/external-api-keys',
      ],
      [await fetch(`${keys}/tok-1`, { method: 'DELETE' }), 'Could not revoke the external API key', 'DELETE /api/mcp/external-api-keys/:id'],
      [await fetch(`${keys}/tok-1/permanent`, { method: 'DELETE' }), 'Could not delete the external API key', 'DELETE /api/mcp/external-api-keys/:id/permanent'],
    ] as const;
    for (const [res, sentence, route] of calls) {
      const text = await res.text();
      expect(res.status, sentence).toBe(500);
      const body = JSON.parse(text) as { requestId: string };
      expect(body, sentence).toEqual({ error: sentence, requestId: expect.any(String) });
      const line = logged.filter((l) => l.fields.requestId === body.requestId);
      const frames = expect.any(Array) as unknown;
      expect(line, sentence).toEqual([
        {
          level: 'error',
          message: sentence,
          fields: { module: 'mcp', requestId: body.requestId, route, failure: { error: 'Error', frames, cause: { error: 'Error', frames } } },
        },
      ]);
      for (const kept of [text, JSON.stringify(line)]) {
        expect(kept, sentence).not.toMatch(/Failed query|delete from/);
        expect(kept, sentence).not.toContain(PARAM);
      }
    }
  });

  it('keeps the status and message of a refusal written for the caller', async () => {
    captureLogs();
    const baseUrl = await mountMcpRoutes({
      externalApiKeyService: { revoke: vi.fn(async () => Promise.reject(new TokenNotFoundError())) },
    });
    const res = await fetch(`${baseUrl}/api/mcp/external-api-keys/tok-1`, { method: 'DELETE' });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe(new TokenNotFoundError().message);
  });
});
