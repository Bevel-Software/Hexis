import type { RequestHandler } from 'express';

/**
 * Every API answer is `Cache-Control: no-store` unless its route says
 * otherwise. Without a header, a browser may cache a response
 * heuristically: Chrome kept a `410` from `/api/workspace?branch=…` on disk,
 * so the change-request dialog showed "HTTP 410" long after the branch
 * existed. A route that wants different caching sets its own header later,
 * and that replaces this one.
 */
export const apiNoStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
