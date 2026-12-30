import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, Response } from 'express';
import type { VersionControlDomainError } from './domain-errors.js';
import type { ILogger } from './logger.contract.js';

/**
 * THE response body for a domain refusal: the error's own message, plus
 * whatever its payload carries, for a client that switches on the shape
 * rather than on the prose.
 *
 * The payload is an open `Record<string, unknown>` and deliberately stays
 * that way — `VersionControlValidationError` takes one from its caller — so this
 * lists no closed set. The discriminator to reach for is `kind`
 * (`path-traversal`, `unreadable-archive`, `no-shared-history`, …), which
 * most refusals carry; beside it they add whatever context that kind needs
 * (`branchName`, `head`/`base`, `conflictedPaths`, `feature`). Read the
 * subclass to know what its own refusal brings.
 *
 * Eight route surfaces built this object by hand, and seven of them spread
 * the payload AFTER the message:
 *
 *   { error: err.message, ...err.payload }   // payload wins
 *
 * A payload is a `Record<string, unknown>`, so a key named `error` is
 * expressible — and in that shape it silently replaces the one line the
 * client renders, leaving a refusal that says something else entirely. The
 * eighth site had it right and said so in a comment; this is that comment
 * made into the only way to build the body.
 *
 * The STATUS is deliberately not decided here. Each surface keeps its own
 * policy for a domain error that is a 5xx — the access routes never show its
 * message, while the workspace routes do — and those differ on purpose, not
 * by drift.
 */
export function domainErrorBody(err: VersionControlDomainError): Record<string, unknown> {
  // Payload FIRST, `error` LAST: the message always wins.
  return { ...(err.payload ?? {}), error: err.message };
}

/** The sentence an error of ours answers in place of the surface's own (see {@link forCaller}). */
const CALLER_SENTENCE = Symbol('callerSentence');

/**
 * `err`, its message marked as written for the caller. For a failure of ours
 * whose surface's sentence would be wrong ("Could not delete the file", when
 * the file is gone and only its folder could not be kept):
 * {@link answerUnexpectedError} answers this message in its place, still as a
 * 500 it logs. Not a `status`: an error with a status is a refusal to
 * whoever catches it on the way, and a failure of ours is not one. The
 * message must hold no other error's words; that error goes under `cause`.
 */
export function forCaller<E extends Error>(err: E): E {
  return Object.defineProperty(err, CALLER_SENTENCE, { value: err.message });
}

/**
 * THE answer for a failure the caller did not cause and cannot act on: a 500
 * with a fixed sentence naming what could not be done (`failed`, or the
 * error's own when it is marked {@link forCaller}) and the `requestId` of its
 * log line, and nothing else of the error. A database driver's message quotes
 * the failed statement and its parameters, which can hold file names,
 * addresses and other personal data. An error written FOR the caller carries
 * its own status and is answered by the surface before it gets here.
 *
 * `bodyOf` is for a surface whose wire format is not `{ error }`. Once the
 * answer has begun there is only the log line to write and the answer to end.
 */
export function answerUnexpectedError(
  res: Response,
  log: ILogger,
  err: unknown,
  failed: string,
  bodyOf: (sentence: string, requestId: string) => unknown = (error, requestId) => ({ error, requestId }),
): void {
  const requestId = logUnexpectedError(res, log, err, failed);
  if (res.headersSent) {
    res.end();
    return;
  }
  const own = read(err, CALLER_SENTENCE);
  res.status(500).json(bodyOf(typeof own === 'string' ? own : failed, requestId));
}

/**
 * The app's last handler, for a failure no route caught (a rejection outside
 * its `try`). Express's own writes the whole error to stderr and, outside
 * production, answers its stack. An error with a 4xx status is the caller's (a
 * body that does not parse) and stays Express's to answer and to write to
 * stderr, its message included. Once the answer has begun it is cut, not
 * ended: nobody may take what was sent for all of it.
 */
export function uncaughtErrorHandler(log: ILogger): ErrorRequestHandler {
  return (err: unknown, _req, res, next) => {
    const status = read(err, 'status');
    if (typeof status === 'number' && status >= 400 && status < 500) return next(err);
    if (!res.headersSent) return answerUnexpectedError(res, log, err, 'Internal server error');
    logUnexpectedError(res, log, err, 'Internal server error');
    res.destroy();
  };
}

/**
 * The log line of an unexpected failure; returns its `requestId`. On its own
 * only where the answer is already out, is not a JSON body or is not a 500.
 *
 * A log is storage, and personal data is never stored unencrypted. So the
 * line says what KIND of failure it was and where, never the error's words:
 * its class, its code and status, its stack frames, the same of its causes,
 * and the route as it is declared (`/file`, not the path asked for).
 */
export function logUnexpectedError(res: Response, log: ILogger, err: unknown, failed: string): string {
  const requestId = randomUUID();
  const { method, baseUrl, route } = res.req;
  log.error(failed, {
    requestId,
    route: `${method} ${baseUrl}${(route as { path?: unknown } | undefined)?.path ?? ''}`,
    failure: wordless(err),
  });
  return requestId;
}

/** Causes deeper than this are not logged; it also ends a chain that loops. */
const MAX_CAUSES = 5;

/** `err` without its words: what its class, its code and its frames say. */
function wordless(err: unknown, depth = 0): Record<string, unknown> {
  if (!isError(err)) return { error: typeof err };
  const code = read(err, 'code');
  const status = read(err, 'status');
  const cause = read(err, 'cause');
  const frames = framesOf(err);
  return {
    error: classOf(err),
    ...(typeof code === 'number' || (typeof code === 'string' && /^\w{1,40}$/.test(code)) ? { code } : {}),
    ...(typeof status === 'number' ? { status } : {}),
    ...(frames.length > 0 ? { frames } : {}),
    ...(cause !== undefined && depth < MAX_CAUSES ? { cause: wordless(cause, depth + 1) } : {}),
  };
}

/** The name an error gives itself, or its constructor's when it gives none; a name that is not an identifier is not one. */
function classOf(err: Error): string {
  const names = [read(err, 'name'), read(read(err, 'constructor'), 'name')];
  return (
    names.find((name): name is string => typeof name === 'string' && name !== 'Error' && /^[A-Za-z_$][\w$]{0,79}$/.test(name)) ??
    'Error'
  );
}

/** One line of a stack that is a frame: a function and a file, line and column. */
const FRAME = /^ {4}at (?:[\w$.<>#[\] ]+ \()?[^\s()]+:\d+:\d+\)?$/;

/**
 * The frames of `err`'s stack. A stack opens with the message, which can hold
 * lines shaped like frames, so they are looked for after it; a stack that
 * does not open with the error's own message (it was reworded since) gives
 * none, for where the old one ends is not known.
 */
function framesOf(err: Error): string[] {
  const stack = read(err, 'stack');
  const message = read(err, 'message');
  if (typeof stack !== 'string' || typeof message !== 'string') return [];
  const at = stack.indexOf(`${message}\n    at `);
  if (at === -1 || !/^[\w$.[\] ]*(?:: )?$/.test(stack.slice(0, at))) return [];
  return stack
    .slice(at + message.length + 1)
    .split('\n')
    .filter((line) => FRAME.test(line))
    .map((line) => line.trim());
}

/** `instanceof Error`, for a value whose prototype may refuse to be read. */
function isError(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

/** `value[key]`, or undefined when there is none or reading it throws: describing a failure never fails. */
function read(value: unknown, key: PropertyKey): unknown {
  try {
    return (value as Record<PropertyKey, unknown> | null | undefined)?.[key];
  } catch {
    return undefined;
  }
}
