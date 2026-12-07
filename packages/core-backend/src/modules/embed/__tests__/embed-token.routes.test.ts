import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmbedTokenRoutes } from '../../../index.js';

/**
 * The connector's mint, mounted ALONE on an empty app (no body parser, no
 * other route), imported from the package root as a host imports it.
 */

let server: Server | null = null;
afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
});

function embedService(configured = true) {
  return {
    sharedSecretConfigured: vi.fn(() => configured),
    verifySharedSecret: vi.fn((s?: string) => s === 'shh'),
    mintToken: vi.fn(async (req: { accountId: string; reference: string }) => ({
      token: `tok-${req.accountId}`,
      embedUrl: `https://hexis.example/embed?token=tok-${req.accountId}`,
    })),
  };
}

async function serveAlone(service: ReturnType<typeof embedService>): Promise<string> {
  const app = express();
  app.use(createEmbedTokenRoutes({ embedService: service }));
  server = app.listen(0);
  await new Promise<void>((r) => server!.once('listening', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const mint = (base: string, secret?: string) =>
  fetch(`${base}/api/embed/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(secret ? { 'x-embed-secret': secret } : {}) },
    body: JSON.stringify({ accountId: 'acc-1', email: 'a@example.com', reference: 'Data/Thing.md' }),
  });

describe('the embed token routes, mounted alone', () => {
  it('mints a token for the right shared secret, from the body it parses itself', async () => {
    const service = embedService();
    const base = await serveAlone(service);
    const res = await mint(base, 'shh');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token: 'tok-acc-1', embedUrl: 'https://hexis.example/embed?token=tok-acc-1' });
    expect(service.mintToken).toHaveBeenCalledWith({ accountId: 'acc-1', email: 'a@example.com', reference: 'Data/Thing.md' });
  });

  it('answers 401 on a wrong secret and mints nothing', async () => {
    const service = embedService();
    const base = await serveAlone(service);
    expect((await mint(base, 'wrong')).status).toBe(401);
    expect((await mint(base)).status).toBe(401);
    expect(service.mintToken).not.toHaveBeenCalled();
  });

  it('answers 404 while no shared secret is configured', async () => {
    const service = embedService(false);
    const base = await serveAlone(service);
    expect((await mint(base, 'shh')).status).toBe(404);
    expect(service.mintToken).not.toHaveBeenCalled();
  });

  it('serves nothing else: the embed page and its data routes are 404 there', async () => {
    const base = await serveAlone(embedService());
    const asked: Array<[string, string]> = [
      ['GET', '/embed'],
      ['GET', '/embed/link'],
      ['GET', '/api/embed/load?token=t'],
      ['GET', '/api/embed/raw?token=t'],
      ['POST', '/api/embed/lock'],
      ['POST', '/api/embed/heartbeat'],
      ['POST', '/api/embed/cancel'],
      ['POST', '/api/embed/save'],
      ['POST', '/api/embed/propose'],
      ['POST', '/api/embed/link'],
      ['GET', '/api/embed/links'],
    ];
    for (const [method, path] of asked) {
      const res = await fetch(base + path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify({ token: 't', content: 'x' }) } : {}),
      });
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 404 });
    }
  });
});
