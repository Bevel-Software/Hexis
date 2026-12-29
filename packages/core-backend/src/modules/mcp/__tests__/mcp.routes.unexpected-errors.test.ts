import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeMountedRoutes, mountMcpRoutes } from './mcp-routes-harness.js';
import { TokenNotFoundError } from '../../tool-auth/index.js';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger, LogFields } from '../../../shared/logger.contract.js';

/**
 * The external API key routes answer a failure the caller did not cause as a
 * fixed sentence. The error's message never reaches the caller: a database
 * driver's quotes the failed statement and its parameters. It goes to the log.
 */

const SQL = 'delete from "external_api_keys" where "id" = $1 and "user_id" = $2';
const PARAM = 'jane.doe@example.com';

function databaseError(): Error {
  return new Error(`Failed query: ${SQL}\nparams: tok-1,${PARAM}`, {
    cause: new Error('connection terminated unexpectedly'),
  });
}

interface Logged {
  message: string;
  fields?: LogFields;
}

let restoreLogger: ILogger | null = null;

afterEach(async () => {
  await closeMountedRoutes();
  if (restoreLogger) setLogger(restoreLogger);
  restoreLogger = null;
  vi.restoreAllMocks();
});

function captureLogs(): Logged[] {
  const lines: Logged[] = [];
  const self: ILogger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (message, fields) => void lines.push({ message, ...(fields ? { fields } : {}) }),
    child: () => self,
  };
  restoreLogger = setLogger(self);
  return lines;
}

describe('external API key routes: an unexpected failure', () => {
  it('answers each route with a fixed sentence, never the query or its parameters, and logs the error whole', async () => {
    const logged = captureLogs();
    const failures = { mint: databaseError(), revoke: databaseError(), remove: databaseError(), list: databaseError() };
    const baseUrl = await mountMcpRoutes({
      externalApiKeyService: {
        mint: vi.fn(async () => Promise.reject(failures.mint)),
        revoke: vi.fn(async () => Promise.reject(failures.revoke)),
        remove: vi.fn(async () => Promise.reject(failures.remove)),
        listForUser: vi.fn(async () => Promise.reject(failures.list)),
      },
    });
    const keys = `${baseUrl}/api/mcp/external-api-keys`;

    const calls = [
      [await fetch(keys), "Couldn't load external API keys.", failures.list],
      [
        await fetch(keys, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'laptop' }) }),
        'Could not create the external API key',
        failures.mint,
      ],
      [await fetch(`${keys}/tok-1`, { method: 'DELETE' }), 'Could not revoke the external API key', failures.revoke],
      [await fetch(`${keys}/tok-1/permanent`, { method: 'DELETE' }), 'Could not delete the external API key', failures.remove],
    ] as const;
    for (const [res, sentence, failure] of calls) {
      const text = await res.text();
      expect(res.status, sentence).toBe(500);
      expect(JSON.parse(text), sentence).toEqual({ error: sentence });
      expect(text, sentence).not.toContain('external_api_keys');
      expect(text, sentence).not.toContain(PARAM);
      expect(logged, sentence).toContainEqual({ message: sentence, fields: { err: failure } });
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
