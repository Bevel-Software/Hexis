import express, { type Express, type Response } from 'express';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { compressFrontend, isCompressibleFrontendType } from './response-compression.js';

const immutableCacheControl = 'public, max-age=31536000, immutable';
const compress = { br: promisify(brotliCompress), gzip: promisify(gzip) };
type Encoding = keyof typeof compress;

function readManifestAssets(root: string): Set<string> {
  const assets = new Set<string>();
  try {
    const manifest: unknown = JSON.parse(readFileSync(path.join(root, 'embed-manifest.json'), 'utf8'));
    if (!manifest || typeof manifest !== 'object') return assets;
    for (const entry of Object.values(manifest) as unknown[]) {
      if (!entry || typeof entry !== 'object') continue;
      const { file, css, assets: referencedAssets } = entry as Record<string, unknown>;
      const files: unknown[] = [
        file,
        ...(Array.isArray(css) ? css : []),
        ...(Array.isArray(referencedAssets) ? referencedAssets : []),
      ];
      for (const value of files) {
        // The manifest is the build's own list of fingerprinted outputs under
        // assets/ (this repo's vite config keeps [hash] in every output name).
        // A build that listed an un-hashed name would get immutable caching
        // for it, so the vite config must keep [hash] in its output names.
        if (typeof value === 'string' && value.startsWith('assets/') && !value.includes('\\') &&
          !value.split('/').some((part) => !part || part.startsWith('.'))) {
          assets.add(path.join(root, value));
        }
      }
    }
  } catch {
    // A custom static directory may not have a Vite manifest. Its files revalidate.
  }
  return assets;
}

async function compressAsset(filename: string, encoding: Encoding) {
  const info = await stat(filename);
  if (!info.isFile() || info.size < 1024) return null;
  const source = await readFile(filename);
  // Match the Brotli quality used by the on-demand middleware.
  const body = encoding === 'br'
    ? await compress.br(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
    : await compress.gzip(source);
  return {
    body,
    etag: `"${createHash('sha256').update(body).digest('base64url')}"`,
    lastModified: info.mtime.toUTCString(),
  };
}

export function serveFrontend(app: Express, frontendDist: string): void {
  const root = path.resolve(frontendDist);
  const assets = readManifestAssets(root);
  const variants = new Map<string, ReturnType<typeof compressAsset>>();
  app.use(async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let urlPath: string;
    try {
      urlPath = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    const filename = path.join(root, urlPath);
    if (!assets.has(filename)) return compressFrontend(req, res, next);
    if (req.headers.range !== undefined) {
      // Let Express serve ranges from the original file, with its own validators.
      res.set('Cache-Control', 'no-store');
      return next();
    }
    if (!urlPath.startsWith('/assets/') || path.posix.normalize(urlPath) !== urlPath) return next();
    const ext = path.extname(filename);
    if (!/^\.(?:m?js|css|svg|json|map)$/i.test(ext)) return next();
    const encoding = req.acceptsEncodings('br', 'gzip', 'identity');
    if (encoding !== 'br' && encoding !== 'gzip') return next();
    const key = `${encoding}:${filename}`;
    let pending = variants.get(key);
    if (!pending) {
      pending = compressAsset(filename, encoding);
      variants.set(key, pending);
    }
    let variant;
    try {
      variant = await pending;
    } catch {
      if (variants.get(key) === pending) variants.delete(key);
      res.set('Cache-Control', 'no-store');
      return next();
    }
    if (!variant) return next();
    res.vary('Accept-Encoding');
    res.set({ ETag: variant.etag, 'Last-Modified': variant.lastModified });
    const match = req.get('If-Match');
    const preconditionFailed = match
      ? match.trim() !== '*' && !match.split(',').some((tag) => tag.trim() === variant.etag)
      : Date.parse(variant.lastModified) > Date.parse(req.get('If-Unmodified-Since') ?? '');
    if (preconditionFailed) {
      res.status(412).set('Cache-Control', 'no-store').end();
      return;
    }
    res.set('Cache-Control', immutableCacheControl);
    if (req.fresh) {
      res.status(304).end();
      return;
    }
    res.type(ext).set('Content-Encoding', encoding).send(variant.body);
  });
  const serveStatic = express.static(root, {
    setHeaders(res: Response, filename) {
      if (assets.has(filename) && !res.hasHeader('Cache-Control')) {
        res.setHeader('Cache-Control', immutableCacheControl);
      }
      if (!res.hasHeader('Content-Type')) res.type(path.extname(filename));
      if (isCompressibleFrontendType(res.getHeader('Content-Type'))) res.vary('Accept-Encoding');
    },
  });
  app.use((req, res, next) => {
    serveStatic(req, res, (err?: { status?: number }) => {
      // Express checks the original file's preconditions after setHeaders.
      if (err?.status === 412) res.set('Cache-Control', 'no-store');
      next(err);
    });
  });
  app.get('{*path}', (req, res) => {
    // OAuth discovery clients must get a 404 for an unknown variant, not HTML.
    if (
      req.path.startsWith('/.well-known/') ||
      req.path.startsWith('/api/') ||
      req.path.startsWith('/login/oauth/')
    ) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.sendFile(path.join(root, 'index.html'));
  });
}
