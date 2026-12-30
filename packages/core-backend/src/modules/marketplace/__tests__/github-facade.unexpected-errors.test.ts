import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, expect, it } from 'vitest';
import { capturingLogger } from '../../../__tests__/capturing-logger.js';
import { setLogger } from '../../../shared/logging.js';
import { createGitHubFacadeRoutes, type GitHubFacadeRoutesDeps } from '../github-facade/github-facade.routes.js';

let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
});

it('a failure of ours keeps the shape a GitHub client reads, and quotes the error neither there nor in the log', async () => {
  const fail = async () => Promise.reject(new Error('Failed query: select 1\nparams: jane.doe@example.com'));
  const { logger, lines } = capturingLogger();
  const restore = setLogger(logger);
  try {
    const app = express();
    app.use(
      createGitHubFacadeRoutes({
        facade: { authorizeRedirect: fail },
        keys: { looksLikeExternalApiKey: () => true, verifyAndLoadToken: fail },
        repo: {},
        owner: 'hexis',
        repoName: 'marketplace',
        publicUrl: 'https://kb.example.com',
      } as unknown as GitHubFacadeRoutesDeps),
    );
    server = await new Promise<Server>((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    for (const [res, message] of [
      [await fetch(`${base}/login/oauth/authorize`), 'Internal error'],
      [await fetch(`${base}/api/v3/repos/hexis/marketplace`, { headers: { authorization: 'Bearer k' } }), 'Authentication backend unavailable'],
    ] as const) {
      expect(res.status).toBe(500);
      const body = (await res.json()) as { requestId: string };
      expect(body).toEqual({ message, requestId: expect.any(String) });
      expect(lines.filter((l) => l.fields.requestId === body.requestId)).toHaveLength(1);
    }
    expect(JSON.stringify(lines)).not.toMatch(/Failed query|select|jane\.doe/);
  } finally {
    setLogger(restore);
  }
});
