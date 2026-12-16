import type { Server } from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDiagnosticsRoutes } from '../diagnostics.routes.js';
import { DiagnosticsService } from '../diagnostics.service.js';
import { createAccountRoutes } from '../../auth/account.routes.js';
import { DiagnosticsRegistry } from '../../../shared/diagnostics/registry.js';
import { ProcessStats } from '../../../shared/diagnostics/process-stats.js';
import type { IAdminAccessService } from '../../admin/index.js';
import type { AuthService } from '../../auth/auth.service.js';

type Snapshot = {
  sseSessions: number;
  commitWorkerLease: { held: boolean };
  git: { running: Array<Record<string, unknown>> };
  cacheBuilds: { inFlight: Array<Record<string, unknown>> };
  requests: { inFlight: Array<{ ageMs: number } & Record<string, unknown>> };
  process: {
    memory: { rssBytes: number };
    eventLoopDelay: { last60s: Record<string, unknown> };
    cpuPercent: Record<string, unknown>;
  };
};

const SECRET = 'ghp_ENVIRONMENT_TOKEN_123';
const EMAIL = 'someone.private@example.com';
let server: Server;
let registry: DiagnosticsRegistry;
let stats: ProcessStats;
let savedToken: string | undefined;

beforeEach(() => {
  savedToken = process.env.GIT_TOKEN;
  process.env.GIT_TOKEN = SECRET;
  registry = new DiagnosticsRegistry();
  stats = new ProcessStats();
  stats.start();
});
afterEach(() => {
  server?.close();
  stats.stop();
  if (savedToken === undefined) delete process.env.GIT_TOKEN;
  else process.env.GIT_TOKEN = savedToken;
});

function makeApp(admin: boolean) {
  const adminAccess: IAdminAccessService = { isAdmin: vi.fn(async () => admin) };
  const service = new DiagnosticsService({ registry, stats, commitWorkerHeld: () => true });
  const app = express();
  app.use((req, _res, next) => {
    req.userId = 'u1';
    req.userEmail = EMAIL;
    next();
  });
  app.use('/api', createDiagnosticsRoutes(service, adminAccess));
  const authService = { listAccounts: vi.fn(async () => []) } as unknown as AuthService;
  const accountErasure = { eraseUser: vi.fn(async () => true) };
  const accountHooks = { runAccountInvited: vi.fn(async () => []), runAccountDeactivated: vi.fn(async () => []) };
  app.use('/api', createAccountRoutes(authService, adminAccess, accountErasure, accountHooks));
  return app;
}

async function listen(app: express.Express): Promise<string> {
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

describe('GET /api/admin/diagnostics', () => {
  it('gives an admin the snapshot', async () => {
    registry.addSseSessionSource(() => 2);
    registry.trackGit('main/kb', ['fetch', '--prune']);
    registry.trackCacheBuild(1, { cache: 'file-tree', workspaceId: 'main', generation: 4 });
    registry.trackRequest({
      method: 'GET',
      route: () => '/api/plugins',
      userId: () => 'u9',
      startedAt: performance.now() - 1500,
      steps: () => [['model', { ms: 12, count: 1 }]].values() as never,
    });
    const base = await listen(makeApp(true));
    const res = await fetch(`${base}/api/admin/diagnostics`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Snapshot;
    expect(Object.keys(body).sort()).toEqual(['cacheBuilds', 'commitWorkerLease', 'git', 'process', 'requests', 'sseSessions', 'takenAt']);
    expect(body.sseSessions).toBe(2);
    expect(body.commitWorkerLease).toEqual({ held: true });
    expect(body.git.running[0]).toMatchObject({ subcommand: 'fetch', flags: ['--prune'], workspace: 'main/kb' });
    expect(body.cacheBuilds.inFlight[0]).toMatchObject({ cache: 'file-tree', workspaceId: 'main', generation: 4 });
    expect(body.requests.inFlight[0]).toMatchObject({ route: '/api/plugins', userId: 'u9' });
    expect(body.requests.inFlight[0].ageMs).toBeGreaterThanOrEqual(1500);
    expect(typeof body.process.memory.rssBytes).toBe('number');
    expect(body.process.eventLoopDelay.last60s).toHaveProperty('p99Ms');
    expect(body.process.cpuPercent).toHaveProperty('last5s');
  });

  it('refuses a non-admin the same way /admin/accounts does', async () => {
    const base = await listen(makeApp(false));
    const refused = await fetch(`${base}/api/admin/diagnostics`);
    const accounts = await fetch(`${base}/api/admin/accounts`);
    expect(refused.status).toBe(403);
    expect(refused.status).toBe(accounts.status);
    expect(await refused.json()).toEqual(await accounts.json());
  });

  it('shows no environment token, email or query string', async () => {
    registry.trackGit('main/kb', [
      '-c', `credential.helper=!f() { echo password=${SECRET}; }; f`,
      'push', '--', `https://${EMAIL}:${SECRET}@host/repo.git?x=1`,
    ]);
    registry.trackRequest({
      method: 'GET',
      route: () => '/api/files/:path',
      userId: () => 'u9',
      startedAt: performance.now() - 20_000,
      steps: () => [].values(),
    });
    registry.trackCacheBuild(2, { cache: 'skills', workspaceId: 'main', generation: 1 })(false);
    const base = await listen(makeApp(true));
    const text = await (await fetch(`${base}/api/admin/diagnostics?token=${SECRET}&mail=${EMAIL}`)).text();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain('x=1');
    expect(text).not.toContain('credential');
    expect(text).not.toContain('?');
  });
});
