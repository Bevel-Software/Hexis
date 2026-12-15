import compression from 'compression';
import type { Request, Response } from 'express';

const frontendType = /^(?:application\/(?:javascript|json)|text\/(?:javascript|css)|image\/svg\+xml)(?:;|$)/i;

export function isCompressibleFrontendType(type: unknown): boolean {
  return typeof type === 'string' && frontendType.test(type);
}

function canCompress(req: Request, res: Response): boolean {
  // A length is known for Express JSON and static files, not open streams.
  // A stream that sets its own Content-Length would pass here and be
  // compressed as well; the dependency then answers chunked. The default
  // filter only checks the type is compressible: the dependency itself
  // refuses Cache-Control: no-transform and answers HEAD unencoded.
  return res.statusCode !== 206 && res.statusCode !== 304 &&
    res.hasHeader('Content-Length') && !res.hasHeader('Content-Disposition') &&
    compression.filter(req, res);
}

export const compressApiJson = compression({
  filter: (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    if (res.statusCode === 304) {
      // Express removes Content-Type and Content-Length on revalidation.
      res.vary('Accept-Encoding');
      return false;
    }
    return canCompress(req, res) && /^application\/json(?:;|$)/i.test(String(res.getHeader('Content-Type')));
  },
});

export const compressFrontend = compression({
  filter: (req, res) =>
    canCompress(req, res) && isCompressibleFrontendType(res.getHeader('Content-Type')),
});
