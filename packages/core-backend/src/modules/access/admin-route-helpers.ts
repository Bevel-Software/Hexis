/**
 * SHARED route plumbing for the access-family routers (access.routes,
 * groups-admin.routes) — one error shape, one input-coercion rule, so the two
 * surfaces can't drift apart again.
 *
 * Error shape: a `VersionControlDomainError` renders as its own status +
 * message + payload; everything else — a raw error OR a 500-status domain
 * error, whose message can be a raw error's — is a failure of ours
 * (`answerUnexpectedError`).
 */

import type express from 'express';
import { logger } from '../../shared/logging.js';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { answerUnexpectedError, domainErrorBody } from '../../shared/http-errors.js';

/** Answer `res` with the one error shape of every access-family route. */
export function sendError(res: express.Response, err: unknown, logTag: string): void {
  if (err instanceof VersionControlDomainError && err.status !== 500) {
    res.status(err.status).json(domainErrorBody(err));
    return;
  }
  answerUnexpectedError(res, logger(logTag), err, 'Internal error.');
}

/**
 * Coerce a request-body field that must be a non-empty string. Rejects arrays,
 * objects, numbers, null — anything `String()` would silently stringify into a
 * bogus principal name / email (`[object Object]`, `"a,b"`) — with a 400
 * instead of persisting garbage. Returns the raw string (untrimmed by default
 * — services trim; pass `trim: true` where the route owns normalization).
 */
export function requireNonEmptyString(
  value: unknown,
  field: string,
  opts?: { trim?: boolean },
): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new VersionControlDomainError(`${field} must be a non-empty string`, 400);
  }
  return opts?.trim ? value.trim() : value;
}
