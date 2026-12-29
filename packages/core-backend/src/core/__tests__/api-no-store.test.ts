import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { apiNoStore } from '../api-no-store.js';

let server: Server | null = null;

afterEach(async () => {
  if (server) await new Promise<void>((resolve, reject) => server!.close((e) => (e ? reject(e) : resolve())));
  server = null;
});

/**
 * A stand-in for the core server's `/api` surface: a gone answer with no
 * header of its own, a route that caches on its own terms, and a non-API path.
 */
async function serve(): Promise<string> {
  const app = express();
  app.use('/api', apiNoStore);
  app.get('/api/workspace', (_req, res) => {
    res.status(410).json({ error: 'gone' });
  });
  app.get('/api/image', (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-cache');
    res.send('png');
  });
  app.get('/app.js', (_req, res) => {
    res.send('js');
  });
  server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server!.once('listening', resolve);
    server!.once('error', reject);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('apiNoStore', () => {
  it('tells the browser not to store an API answer, a 410 included', async () => {
    const base = await serve();
    const res = await fetch(`${base}/api/workspace?branch=suggestions/x`);
    expect(res.status).toBe(410);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it("keeps a route's own Cache-Control", async () => {
    const base = await serve();
    const res = await fetch(`${base}/api/image`);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
  });

  it('leaves paths outside /api alone', async () => {
    const base = await serve();
    const res = await fetch(`${base}/app.js`);
    expect(res.headers.get('cache-control')).toBeNull();
  });
});
