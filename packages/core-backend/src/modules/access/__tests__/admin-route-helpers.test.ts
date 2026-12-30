import type express from 'express';
import { describe, expect, it } from 'vitest';

import { requireNonEmptyString, sendError } from '../admin-route-helpers.js';
import { capturingLogger } from '../../../__tests__/capturing-logger.js';
import { VersionControlDomainError } from '../../../shared/domain-errors.js';
import { setLogger } from '../../../shared/logging.js';
import { AccessMutationError } from '../access-mutation.service.js';

/** What `sendError` answers `err` with, and what it logged. */
function answered(err: unknown): { status: number; body: Record<string, unknown>; logged: string } {
  const { logger, lines } = capturingLogger();
  const restore = setLogger(logger);
  const got = { status: 0, body: {} as Record<string, unknown> };
  const res = {
    headersSent: false,
    req: { method: 'GET', baseUrl: '/api', route: { path: '/x' } },
    status: (code: number) => {
      got.status = code;
      return { json: (body: Record<string, unknown>) => void (got.body = body) };
    },
  } as unknown as express.Response;
  try {
    sendError(res, err, 'test');
  } finally {
    setLogger(restore);
  }
  return { ...got, logged: JSON.stringify(lines) };
}

describe('sendError — the shared access-family error shape', () => {
  it('a domain error keeps its status, message, and payload, and is not logged', () => {
    const err = new VersionControlDomainError('groups are being edited', 409, { kind: 'idp-mode' });
    expect(answered(err)).toEqual({ status: 409, body: { error: 'groups are being edited', kind: 'idp-mode' }, logged: '[]' });
    const later = new VersionControlDomainError('Try again in a moment.', 503);
    expect(answered(later)).toEqual({ status: 503, body: { error: 'Try again in a moment.' }, logged: '[]' });
  });

  it('a 500-status DOMAIN error, whose message can be a raw one, and a raw error are generic 500s; the log has no word of either', () => {
    for (const err of [
      new AccessMutationError("ENOENT: open '/srv/kb/secret-folder/access.md'", 500),
      new Error('db connection string postgres://u:p@host/secret-folder'),
    ]) {
      const { status, body, logged } = answered(err);
      expect(status).toBe(500);
      expect(body).toEqual({ error: 'Internal error.', requestId: expect.any(String) });
      expect(logged).toContain(body.requestId);
      expect(logged).not.toContain('secret-folder');
    }
  });

  it("a payload key named 'error' cannot overwrite the client-facing message", () => {
    const err = new VersionControlDomainError('the real message', 422, { error: 'spoofed', kind: 'x' });
    expect(answered(err).body).toEqual({ error: 'the real message', kind: 'x' });
  });
});

describe('requireNonEmptyString', () => {
  it('accepts a plain string and rejects non-strings with a 400 domain error', () => {
    expect(requireNonEmptyString('ok', 'field')).toBe('ok');
    for (const bad of [42, null, undefined, ['a'], { a: 1 }, '   ']) {
      let caught: unknown;
      try {
        requireNonEmptyString(bad, 'field');
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(VersionControlDomainError);
      expect((caught as VersionControlDomainError).status).toBe(400);
    }
  });
});
