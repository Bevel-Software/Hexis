/**
 * SHARED route plumbing for the access-family routers (access.routes,
 * groups-admin.routes) — one error shape, one input-coercion rule, so the two
 * surfaces can't drift apart again.
 *
 * Error shape: a sub-500 `VersionControlDomainError` renders as its own status +
 * message + payload; everything else is a failure of ours: logged, and answered
 * with a generic message. That includes a 5xx domain error, whose message can
 * quote a raw one (a space whose content could not be moved says what git or
 * the database said); it keeps its status.
 */

import type express from 'express';
import { logger } from '../../shared/logging.js';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { answerUnexpectedError, domainErrorBody, logUnexpectedError } from '../../shared/http-errors.js';

/** Answer `res` with the one error shape of every access-family route. */
export function sendError(res: express.Response, err: unknown, logTag: string): void {
  const failed = 'Internal error.';
  if (err instanceof VersionControlDomainError && err.status !== 500) {
    const body = err.status < 500 ? domainErrorBody(err) : { error: failed, requestId: logUnexpectedError(res, logger(logTag), err, failed) };
    res.status(err.status).json(body);
    return;
  }
  answerUnexpectedError(res, logger(logTag), err, failed);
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
