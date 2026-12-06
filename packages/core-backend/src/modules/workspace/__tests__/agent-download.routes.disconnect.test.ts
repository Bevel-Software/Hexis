import http, { type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ReadStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentDownloadRoutes } from '../agent-download.routes.js';

/**
 * A link is claimed across the server-workers' shared store, which is
 * awaited. A client that goes away during that wait has had its `close`
 * before the route listens for it, and that event does not come again:
 * nothing would then remove the spent link's bytes, and a file would be
 * opened for a response nobody reads.
 *
 * The store here is a stand-in that claims when the test says so, so the
 * disconnect can be placed inside the wait.
 */
describe('the download route, when the client leaves while its link is being claimed', () => {
  const servers: HttpServer[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    // Also when a test failed: the spy on every file stream must not outlive it.
    vi.restoreAllMocks();
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => (s.closeAllConnections(), s.close(() => r())))));
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  async function serve() {
    const dir = await mkdtemp(join(tmpdir(), 'download-disconnect-'));
    dirs.push(dir);
    const file = join(dir, 'bytes.bin');
    await writeFile(file, 'the bytes');
    let claim: (() => void) | undefined;
    const asked = vi.fn();
    const finished: string[] = [];
    const downloads = {
      claim: (token: string) => {
        asked(token);
        return new Promise((resolve) => {
          claim = () =>
            resolve({ absolutePath: file, bytes: 9, filename: 'bytes.bin', contentType: 'application/octet-stream' });
        });
      },
      finish: async (token: string) => void finished.push(token),
    };
    const app = express();
    // What the SERVER saw of the response closing, heard before the route
    // runs: the test waits on this, not on the clock.
    let sawClose: () => void = () => undefined;
    const serverSawClose = new Promise<void>((resolve) => (sawClose = resolve));
    app.use((_req, res, next) => {
      res.on('close', sawClose);
      next();
    });
    app.use('/api', createAgentDownloadRoutes({ downloads: downloads as never }));
    const server = await new Promise<HttpServer>((r) => {
      const s = app.listen(0, () => r(s));
    });
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    return { port, asked, finished, serverSawClose, claimNow: () => claim!() };
  }

  it('removes the spent link\'s bytes, once, though the response had closed before the claim was answered', async () => {
    const { port, asked, finished, serverSawClose, claimNow } = await serve();
    const req = http.get({ port, path: '/api/agent/downloads/the-token' });
    req.on('error', () => undefined);
    await vi.waitFor(() => expect(asked).toHaveBeenCalledWith('the-token'));
    // The client goes away while the claim is out, and the server has seen
    // the response close: the route's own listener is not attached yet.
    req.destroy();
    await serverSawClose;
    expect(finished).toEqual([]);
    claimNow();
    await vi.waitFor(() => expect(finished).toEqual(['the-token']));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(finished).toEqual(['the-token']);
  });

  /**
   * A pipe does not close its source when the response goes away in the
   * middle of a send. Left open, the handle outlives the request, on a file
   * that is about to be removed; and the bytes could not be removed at all
   * where an open file cannot be.
   */
  it('closes the file it was sending when the client leaves in the middle of the send', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'download-midsend-'));
    dirs.push(dir);
    const file = join(dir, 'large.bin');
    // Far more than the socket takes at once, so the send is still under way when the client leaves.
    await writeFile(file, Buffer.alloc(64 * 1024 * 1024, 1));
    const finished: string[] = [];
    let removed: (() => void) | undefined;
    const wasRemoved = new Promise<void>((resolve) => (removed = resolve));
    // Every file stream the route opens, as it is when the bytes are removed.
    const destroy = vi.spyOn(ReadStream.prototype, 'destroy');
    let closedWhenRemoved: boolean[] = [];
    const downloads = {
      claim: async () => ({ absolutePath: file, bytes: 64 * 1024 * 1024, filename: 'large.bin', contentType: 'application/octet-stream' }),
      // What the store does: remove the bytes.
      finish: async (token: string) => {
        closedWhenRemoved = (destroy.mock.instances as unknown as ReadStream[]).map((stream) => stream.closed);
        await rm(file);
        finished.push(token);
        removed!();
      },
    };
    const app = express();
    app.use('/api', createAgentDownloadRoutes({ downloads: downloads as never }));
    const server = await new Promise<HttpServer>((r) => {
      const s = app.listen(0, () => r(s));
    });
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    await new Promise<void>((resolve) => {
      const req = http.get({ port, path: '/api/agent/downloads/the-token' }, (res) => {
        // The first bytes have arrived: leave.
        res.once('data', () => {
          req.destroy();
          resolve();
        });
      });
      req.on('error', () => undefined);
    });
    await wasRemoved;
    expect(finished).toEqual(['the-token']);
    // The route closed the file it was sending, and had seen it closed
    // before it asked for the bytes to be removed.
    expect(destroy).toHaveBeenCalled();
    expect(closedWhenRemoved.length).toBeGreaterThan(0);
    expect(closedWhenRemoved.every(Boolean)).toBe(true);
  });

  it('serves the bytes, and removes them once, to a client that stayed', async () => {
    const { port, asked, finished, claimNow } = await serve();
    const body = new Promise<string>((resolve, reject) => {
      http
        .get({ port, path: '/api/agent/downloads/the-token' }, (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (text += chunk));
          res.on('end', () => resolve(text));
        })
        .on('error', reject);
    });
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    claimNow();
    expect(await body).toBe('the bytes');
    await vi.waitFor(() => expect(finished).toEqual(['the-token']));
  });
});
