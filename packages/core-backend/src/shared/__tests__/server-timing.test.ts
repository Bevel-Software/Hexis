import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect, afterEach } from 'vitest';

import { createServerTimingMiddleware, serverTimingHeaderEnabled, timed, timedSync } from '../server-timing.js';
import { setLogger } from '../logging.js';
import type { ILogger, LogFields } from '../logger.contract.js';

let server: Server | null = null;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

async function start(opts: { header: boolean; slowMs?: number }): Promise<string> {
  const app = express();
  app.use(createServerTimingMiddleware(opts));
  app.get('/api/plugins', async (_req, res) => {
    await timed('model', async () => new Promise((r) => setTimeout(r, 5)));
    await timed('catalog', async () => undefined);
    await timed('catalog', async () => undefined);
    timedSync('resolver', () => 1 + 1);
    res.json({ ok: true });
  });
  app.get('/api/plain', (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/api/items/:id', (_req, res) => {
    res.json({ ok: true });
  });
  server = app.listen(0);
  await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe('server timing', () => {
  it('is off unless SERVER_TIMING=on', () => {
    expect(serverTimingHeaderEnabled({})).toBe(false);
    expect(serverTimingHeaderEnabled({ SERVER_TIMING: 'off' })).toBe(false);
    expect(serverTimingHeaderEnabled({ SERVER_TIMING: '1' })).toBe(false);
    expect(serverTimingHeaderEnabled({ SERVER_TIMING: 'on' })).toBe(true);
    expect(serverTimingHeaderEnabled({ SERVER_TIMING: ' ON ' })).toBe(true);
  });

  it('writes no header when off', async () => {
    const base = await start({ header: false });
    const res = await fetch(`${base}/api/plugins`);
    expect(res.status).toBe(200);
    expect(res.headers.get('server-timing')).toBeNull();
  });

  it('names the steps and the total when on', async () => {
    const base = await start({ header: true });
    const res = await fetch(`${base}/api/plugins`);
    const header = res.headers.get('server-timing') ?? '';
    expect(header).toMatch(/model;dur=\d+\.\d/);
    expect(header).toMatch(/catalog;dur=\d+\.\d;desc="x2"/);
    expect(header).toMatch(/resolver;dur=/);
    expect(header).toMatch(/total;dur=\d+\.\d$/);
  });

  it('carries the header on a 304 too', async () => {
    const base = await start({ header: true });
    const first = await fetch(`${base}/api/plain`);
    const etag = first.headers.get('etag')!;
    // `node:http`, not `fetch`: undici adds `Cache-Control: no-cache` to a
    // conditional request, and Express then never answers 304.
    const second = await new Promise<http.IncomingMessage>((resolve) => {
      http.get(`${base}/api/plain`, { headers: { 'If-None-Match': etag } }, (r) => {
        r.resume();
        resolve(r);
      });
    });
    expect(second.statusCode).toBe(304);
    expect(second.headers['server-timing']).toMatch(/^total;dur=/);
  });

  it('runs a step outside a request without recording it', async () => {
    await expect(timed('model', async () => 42)).resolves.toBe(42);
    expect(timedSync('resolver', () => 7)).toBe(7);
    // The outside steps left nothing behind: the next request's header
    // carries exactly its own steps, once each.
    const base = await start({ header: true });
    const res = await fetch(`${base}/api/plugins`);
    expect(res.headers.get('server-timing')).toMatch(
      /^model;dur=[\d.]+, catalog;dur=[\d.]+;desc="x2", resolver;dur=[\d.]+, total;dur=[\d.]+$/,
    );
  });

  it('logs a slow request with its steps at info', async () => {
    const lines: { message: string; fields?: LogFields }[] = [];
    const capture: ILogger = {
      debug: () => {},
      info: (message, fields) => lines.push({ message, fields }),
      warn: () => {},
      error: () => {},
      child: () => capture,
    };
    const previous = setLogger(capture);
    try {
      const base = await start({ header: false, slowMs: 0 });
      await fetch(`${base}/api/plugins?x=1`);
      await new Promise((r) => setTimeout(r, 10));
      const plugins = lines.find((l) => l.message === 'slow request');
      expect(plugins?.fields).toMatchObject({ method: 'GET', route: '/api/plugins', status: 200 });
      expect(Object.keys(plugins?.fields?.steps as object)).toEqual(['model', 'catalog', 'resolver']);
      // A route with a dynamic value logs the pattern, never the URL.
      await fetch(`${base}/api/items/42?x=1`);
      await new Promise((r) => setTimeout(r, 10));
      const item = lines.find(
        (l) => l.message === 'slow request' && (l.fields as { route?: string }).route?.startsWith('/api/items/'),
      );
      expect(item?.fields).toMatchObject({ method: 'GET', route: '/api/items/:id', status: 200 });
      expect(item?.fields?.route).not.toContain('42');
    } finally {
      setLogger(previous);
    }
  });
});

describe('server timing on a mounted route', () => {
  it('carries the total on an ordinary JSON route', async () => {
    // The middleware sits ahead of the routes, the way createCoreServer
    // mounts it; the route's own answer carries the header.
    const app = express();
    app.use(createServerTimingMiddleware({ header: true }));
    app.get('/branches', async (_req, res) => {
      res.json({ ok: true });
    });
    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/branches`);
    expect(res.status).toBe(200);
    expect(res.headers.get('server-timing')).toMatch(/^total;dur=/);
  });
});
