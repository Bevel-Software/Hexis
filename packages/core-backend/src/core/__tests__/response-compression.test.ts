import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { compressApiJson } from '../response-compression.js';

const data = { value: 'sample JSON text '.repeat(100) };
let base: string;
let server: http.Server;

beforeAll(async () => {
  const app = express();
  app.use('/api', compressApiJson);
  app.get('/api/data', (_req, res) => res.json(data));
  app.post('/api/data', (_req, res) => res.json(data));
  app.get('/api/small', (_req, res) => res.json({ ok: true }));
  app.get('/api/export', (_req, res) => res.attachment('export.json').json(data));
  app.get('/api/no-transform', (_req, res) => {
    res.set('Cache-Control', 'no-store, no-transform');
    res.json(data);
  });
  app.get('/api/chunks', (_req, res) => {
    res.type('application/json');
    res.write('{"value":');
    res.end(`${JSON.stringify(data.value)}}`);
  });
  server = await new Promise<http.Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

function request(path: string, headers: http.OutgoingHttpHeaders = {}, method = 'GET') {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    http.request(base + path, { headers, method }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    }).on('error', reject).end();
  });
}

it('gzip encodes large API JSON only when the client accepts gzip', async () => {
  const gzip = await request('/api/data', { 'accept-encoding': 'gzip' });
  expect(gzip.headers['content-encoding']).toBe('gzip');
  expect(gzip.headers.vary).toBe('Accept-Encoding');
  expect(JSON.parse(gunzipSync(gzip.body).toString())).toEqual(data);

  const plain = await request('/api/data');
  expect(plain.headers['content-encoding']).toBeUndefined();
  expect(plain.headers.vary).toBe('Accept-Encoding');
  expect(JSON.parse(plain.body.toString())).toEqual(data);
});

it.each(['GET', 'HEAD'])('keeps Vary on 304 for API %s', async (method) => {
  const headers = { 'accept-encoding': 'gzip' };
  const gzip = await request('/api/data', headers);
  expect(gzip.status).toBe(200);
  expect(gzip.headers['content-encoding']).toBe('gzip');
  expect(gzip.headers.vary).toBe('Accept-Encoding');

  const notModified = await request('/api/data', { ...headers, 'if-none-match': gzip.headers.etag }, method);
  expect(notModified.status).toBe(304);
  expect(notModified.headers.vary).toBe(gzip.headers.vary);
  expect(notModified.headers['content-encoding']).toBeUndefined();
  expect(notModified.body.length).toBe(0);
});

it.each(['/api/small', '/api/export', '/api/chunks'])('does not compress %s', async (path) => {
  const res = await request(path, { 'accept-encoding': 'gzip' });
  expect(res.headers['content-encoding']).toBeUndefined();
  expect(JSON.parse(res.body.toString())).toEqual(path === '/api/small' ? { ok: true } : data);
});

it('does not compress a large JSON answer that sets Cache-Control: no-transform', async () => {
  const res = await request('/api/no-transform', { 'accept-encoding': 'gzip' });
  expect(res.headers['content-encoding']).toBeUndefined();
  expect(res.headers['cache-control']).toBe('no-store, no-transform');
  expect(JSON.parse(res.body.toString())).toEqual(data);
});

it.each(['br', 'deflate'])('negotiates %s for large API JSON', async (encoding) => {
  const res = await request('/api/data', { 'accept-encoding': encoding });
  expect(res.headers['content-encoding']).toBe(encoding);
  expect(res.headers.vary).toBe('Accept-Encoding');
  const body = (encoding === 'br' ? brotliDecompressSync : inflateSync)(res.body);
  expect(JSON.parse(body.toString())).toEqual(data);
});

it('answers an unconditional HEAD with the representation headers and no body', async () => {
  const head = await request('/api/data', { 'accept-encoding': 'gzip' }, 'HEAD');
  // HEAD is never encoded, so its length is the identity representation's.
  const get = await request('/api/data');
  expect(head.status).toBe(200);
  expect(head.headers['content-encoding']).toBeUndefined();
  expect(head.headers.vary).toBe('Accept-Encoding');
  expect(head.headers['content-length']).toBe(get.headers['content-length']);
  expect(head.body.length).toBe(0);
});

it('does not compress a large POST answer', async () => {
  const res = await request('/api/data', { 'accept-encoding': 'gzip', 'content-type': 'application/json' }, 'POST');
  expect(res.status).toBe(200);
  expect(res.headers['content-encoding']).toBeUndefined();
  expect(JSON.parse(res.body.toString())).toEqual(data);
});
