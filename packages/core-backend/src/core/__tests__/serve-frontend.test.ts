import express from 'express';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brotliCompress, brotliDecompressSync, gzip, gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { serveFrontend } from '../serve-frontend.js';

vi.mock('node:zlib', async (importOriginal) => {
  const zlib = await importOriginal<typeof import('node:zlib')>();
  return { ...zlib, brotliCompress: vi.fn(zlib.brotliCompress), gzip: vi.fn(zlib.gzip) };
});

const html = '<!doctype html><title>Hexis</title>';
const script = 'console.log("Hexis");\n'.repeat(100);
const cssBody = 'body{color:#333}\n'.repeat(100);
const asset = '/assets/x-aB1_De2x.js';
const retryAsset = '/assets/retry-aB1_De2x.js';
const css = '/assets/s-aB1_De2x.css';
const smallCss = '/assets/tiny-aB1_De2x.css';
const icon = '/assets/icon-aB1_De2x.png';
const unlisted = '/assets/help-download.js';
const rootScript = '/root-aB1_De2x.js';
let root: string;
let base: string;
let server: http.Server;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'serve-frontend-'));
  await mkdir(path.join(root, 'assets'));
  for (const [file, body] of [
    ['/index.html', html], [asset, script], [css, cssBody], [smallCss, 'body{}'], [icon, 'png'],
    [retryAsset, script], [unlisted, script], [rootScript, script], ['/favicon.png', 'png'],
    ['/embed-manifest.json', JSON.stringify({
      'index.html': { file: asset.slice(1), css: [css.slice(1), smallCss.slice(1)], assets: [icon.slice(1)] },
      'retry.js': { file: retryAsset.slice(1) },
      'root.js': { file: rootScript.slice(1) },
    })],
  ]) {
    await writeFile(path.join(root, file), body);
  }
  const app = express();
  serveFrontend(app, root);
  server = await new Promise<http.Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (root) await rm(root, { force: true, recursive: true });
});

function request(url: string, headers: http.OutgoingHttpHeaders = {}, method = 'GET') {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    http.request(base + url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    }).on('error', reject).end();
  });
}

it('shares each compressed manifest asset across concurrent requests and keeps variant validators', async () => {
  const results = await Promise.all(['gzip', 'br', 'gzip', 'br'].map((encoding) =>
    request(asset, { 'accept-encoding': encoding === 'br' ? 'gzip;q=0.1, br' : 'br;q=0, gzip' }),
  ));
  expect(gzip).toHaveBeenCalledTimes(1);
  expect(brotliCompress).toHaveBeenCalledTimes(1);
  const identity = await request(asset, { 'accept-encoding': 'br;q=0, gzip;q=0' });
  expect(identity.body.toString()).toBe(script);
  expect(identity.headers['content-encoding']).toBeUndefined();
  expect(identity.headers.vary).toBe('Accept-Encoding');
  expect(identity.headers.etag).not.toBe(results[0].headers.etag);
  expect(results[0].headers.etag).not.toBe(results[1].headers.etag);

  for (const [i, res] of results.entries()) {
    const encoding = i % 2 === 0 ? 'gzip' : 'br';
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers['content-type']).toBe(identity.headers['content-type']);
    expect(res.headers['content-encoding']).toBe(encoding);
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
    expect(res.headers.vary).toBe('Accept-Encoding');
    expect((encoding === 'gzip' ? gunzipSync : brotliDecompressSync)(res.body).toString()).toBe(script);
    expect(res.headers.etag).toBe(results[i % 2].headers.etag);
    expect(res.headers['last-modified']).toBe(identity.headers['last-modified']);

    const notModified = await request(asset, { 'accept-encoding': encoding, 'if-none-match': res.headers.etag });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.vary).toBe(res.headers.vary);
    expect(notModified.headers.etag).toBe(res.headers.etag);
    expect(notModified.headers['content-encoding']).toBeUndefined();
    expect(notModified.body.length).toBe(0);
  }
  expect(gzip).toHaveBeenCalledTimes(1);
  expect(brotliCompress).toHaveBeenCalledTimes(1);
});

it('sends the selected representation headers and no body for HEAD', async () => {
  const headers = { 'accept-encoding': 'gzip' };
  const head = await request(asset, headers, 'HEAD');
  const get = await request(asset, headers);
  expect(head.status).toBe(200);
  for (const field of ['content-type', 'content-length', 'content-encoding', 'vary', 'etag']) {
    expect(head.headers[field]).toBe(get.headers[field]);
  }
  expect(head.body.length).toBe(0);
});

it('keeps ranges uncompressed and does not apply an encoded validator to a range', async () => {
  const headers = { 'accept-encoding': 'gzip' };
  const partial = await request(asset, { ...headers, range: 'bytes=0-1023' });
  expect(partial.status).toBe(206);
  expect(partial.headers['cache-control']).toBe('no-store');
  expect(partial.headers['content-range']).toBe(`bytes 0-1023/${script.length}`);
  expect(partial.headers['content-encoding']).toBeUndefined();
  expect(partial.body.toString()).toBe(script.slice(0, 1024));
  expect(partial.headers.vary).toBe('Accept-Encoding');

  const full = await request(asset, headers);
  const mismatched = await request(asset, { ...headers, range: 'bytes=0-1023', 'if-range': full.headers.etag });
  expect(mismatched.status).toBe(200);
  expect(mismatched.headers['cache-control']).toBe('no-store');
  expect(mismatched.headers['content-encoding']).toBeUndefined();
  expect(mismatched.body.toString()).toBe(script);

  const unsatisfiable = await request(asset, { ...headers, range: `bytes=${script.length}-` });
  expect(unsatisfiable.status).toBe(416);
  expect(unsatisfiable.headers['cache-control']).toBe('no-store');
});

it.each(['gzip', 'identity'])('checks %s preconditions before granting immutable caching', async (encoding) => {
  const headers = { 'accept-encoding': encoding };
  const { headers: { etag } } = await request(asset, headers);
  const matched = await request(asset, { ...headers, 'if-match': etag });
  expect(matched.status).toBe(200);
  expect(matched.headers['cache-control']).toBe('public, max-age=31536000, immutable');

  for (const precondition of [{ 'if-match': '"other"' }, { 'if-unmodified-since': 'Thu, 01 Jan 1970 00:00:00 GMT' }]) {
    const failed = await request(asset, { ...headers, ...precondition });
    expect(failed.status).toBe(412);
    expect(failed.headers['cache-control']).toBe('no-store');
  }
});

it('does not cache a compression fallback and retries compression on the next request', async () => {
  vi.mocked(gzip).mockImplementationOnce(() => { throw new Error('Cannot compress asset'); });
  const headers = { 'accept-encoding': 'gzip' };
  const fallback = await request(retryAsset, headers);
  expect(fallback.status).toBe(200);
  expect(fallback.headers['cache-control']).toBe('no-store');
  expect(fallback.headers['content-encoding']).toBeUndefined();
  expect(fallback.headers.vary).toBe('Accept-Encoding');
  expect(fallback.body.toString()).toBe(script);

  const retry = await request(retryAsset, headers);
  expect(retry.status).toBe(200);
  expect(retry.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  expect(retry.headers['content-encoding']).toBe('gzip');
  expect(gunzipSync(retry.body).toString()).toBe(script);
});

it('compresses a large manifest CSS from the css list with Brotli', async () => {
  const res = await request(css, { 'accept-encoding': 'br' });
  expect(res.status).toBe(200);
  expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  expect(res.headers['content-encoding']).toBe('br');
  expect(res.headers.vary).toBe('Accept-Encoding');
  expect(brotliDecompressSync(res.body).toString()).toBe(cssBody);
});

it.each([smallCss, icon])('keeps %s unencoded with immutable caching', async (url) => {
  const res = await request(url, { 'accept-encoding': 'br' });
  expect(res.status).toBe(200);
  expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  expect(res.headers['content-encoding']).toBeUndefined();
  expect(res.headers.vary).toBe(url === smallCss ? 'Accept-Encoding' : undefined);
  expect(res.body.toString()).toBe(url === smallCss ? 'body{}' : 'png');
});

it.each([
  ['/', html, false], ['/index.html', html, false], ['/skills-and-tools', html, false],
  ['/favicon.png', 'png', false], [unlisted, script, true], [rootScript, script, true],
] as const)('keeps %s revalidating with consistent Vary', async (url, body, compressible) => {
  const headers = { 'accept-encoding': 'gzip' };
  const res = await request(url, headers);
  expect(res.status).toBe(200);
  expect(res.headers['cache-control']).toBe('public, max-age=0');
  expect(res.headers.vary).toBe(compressible ? 'Accept-Encoding' : undefined);
  expect(res.headers['content-encoding']).toBe(compressible ? 'gzip' : undefined);
  expect((compressible ? gunzipSync(res.body) : res.body).toString()).toBe(body);
  const notModified = await request(url, { ...headers, 'if-none-match': res.headers.etag });
  expect(notModified.status).toBe(304);
  expect(notModified.headers.vary).toBe(res.headers.vary);
});

it.each(['/api/unknown', '/.well-known/unknown', '/login/oauth/unknown'])('does not send the SPA for %s', async (url) => {
  const res = await fetch(base + url);
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'Not found' });
});
