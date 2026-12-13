import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { realDisk } from '../../../__tests__/real-disk.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';

import type { WorkspaceService } from '../../workspace/index.js';
import { realAuthService, noBotAddresses } from '../../../__tests__/real-auth.js';
import type { VersionControlService } from '../../version-control/index.js';
import type { VersionControlEventBus } from '../../version-control/index.js';
import { accessOverMemory } from '../../../__tests__/real-access.js';
import type { AccessMutationService } from '../access-mutation.service.js';
import { createAccessRoutes } from '../access.routes.js';
import { usersDbDouble } from './users-db-double.js';
import { testKbContext } from '../../../__tests__/kb-context.js';

/**
 * HTTP-level contract tests for the /api/access/roles routes: the admin gate
 * (non-admin → 403), the GET roster shape, the REMOVED role-CRUD endpoints
 * (404 — roles are app-defined capabilities), and that service-layer
 * invariant errors (self-admin-removal → 409 { kind }) surface with the
 * right status. The membership logic itself is covered by
 * roles-admin.service.test; here we pin the route wiring + error mapping.
 */

const KB = 'knowledge-base';
const ADMIN = { id: 'u-admin', email: 'razvan@bevel.software', name: 'Razvan' };
const MEMBER = { id: 'u-felix', email: 'felix@example.com', name: 'Felix' };

/** Temp workspace dirs to clean up after each test. */
const tmpDirs: string[] = [];

async function makeHarness(opts: { isAdmin?: boolean } = {}): Promise<{ server: Server; baseUrl: string; txLog: string[] }> {
  const caller = (opts.isAdmin ?? true) ? ADMIN : MEMBER;

  // A repository with no rule files: the roster's reference scan finds nothing.
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-roles-routes-'));
  tmpDirs.push(workspaceDir);
  await fs.mkdir(path.join(workspaceDir, KB), { recursive: true });

  const rolesGroups = await rolesGroupsOf({
    roles: { Admin: ['razvan@bevel.software', 'juan@bevel.software'], Sales: ['felix@example.com'] },
  });
  const workspaceService = {
    getOrCreateForBranch: vi.fn(async () => ({})),
    getWorkspacePath: vi.fn(async () => workspaceDir),
    readFile: vi.fn(async (_id: string, wsRel: string) => fs.readFile(path.join(workspaceDir, wsRel), 'utf-8')),
  } as unknown as WorkspaceService;
  // The real access model over the same roles: the routes' admin gate is its `isAdmin`.
  const { access: accessControl, rules } = accessOverMemory(rolesGroups);
  const versionControlService = {} as unknown as VersionControlService;

  const eventBus = { emit: vi.fn() } as unknown as VersionControlEventBus;
  const users = usersDbDouble([{ email: 'off@example.com', deactivatedAt: new Date('2026-09-01T00:00:00Z') }, 'on@example.com']);
  // What happened inside each users transaction, in order: the lock taken
  // with `execute` (rendered), and who was an Admin when it ended.
  const txLog: string[] = [];
  const db = {
    select: () => users.select(),
    transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      txLog.push('begin');
      const tx = {
        execute: async (query: SQL) => {
          const { sql, params } = new PgDialect().sqlToQuery(query);
          txLog.push(`${sql} ${JSON.stringify(params)}`);
          return [];
        },
        select: () => users.select(),
      };
      try {
        return await cb(tx);
      } finally {
        const admins = (await rolesGroups.current()).roles.find((r) => r.name === 'Admin')!.members;
        txLog.push(`end: ${['on@example.com', 'new@example.com'].filter((e) => admins.includes(e)).join(', ') || 'none'}`);
      }
    },
  } as unknown as typeof users;

  // The real auth service over the same double, so the promotion's switch
  // lock and read run as they do in production (`whileSwitchedOn`).
  const authService = realAuthService(db, { jwtSecret: 'test', adminEmail: '', adminPassword: '', allowedEmailDomains: [] }, undefined, noBotAddresses);
  vi.spyOn(authService, 'getUserById').mockImplementation(async () => caller);

  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    (req as unknown as { userId: string }).userId = caller.id;
    next();
  });
  app.use(
    '/api',
    createAccessRoutes(accessControl, {} as unknown as AccessMutationService, rules, authService, authService, eventBus, db, testKbContext({ kbDirName: KB }), rolesGroups),
  );

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}`, txLog };
}

function close(s: Server): Promise<void> {
  return new Promise((resolve, reject) => s.close((e) => (e ? reject(e) : resolve())));
}

describe('/api/access/roles routes', () => {
  let server: Server | null = null;
  afterEach(async () => {
    if (server) await close(server);
    server = null;
    await Promise.all(tmpDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
  });

  it('GET returns the roster with Admin marked', async () => {
    const h = await makeHarness();
    server = h.server;
    const res = await fetch(`${h.baseUrl}/api/access/roles`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roles: { canonical: string; isAdmin: boolean }[] };
    expect(body.roles.map((r) => r.canonical)).toEqual(['admin', 'sales', 'create spaces']);
    expect(body.roles.find((r) => r.canonical === 'admin')!.isAdmin).toBe(true);
  });

  it('a non-admin is refused on GET roster too: the roster is admin-only, and the refusal says who to ask', async () => {
    const h = await makeHarness({ isAdmin: false });
    server = h.server;
    const res = await fetch(`${h.baseUrl}/api/access/roles`);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Only an Admin can see and change app roles. Ask an Admin.', kind: 'admin-required' });
  });

  it('a non-admin is refused on the surviving mutating routes (403)', async () => {
    const h = await makeHarness({ isAdmin: false });
    server = h.server;
    const addMember = await fetch(`${h.baseUrl}/api/access/roles/sales/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'x@example.com' }),
    });
    expect(addMember.status).toBe(403);
    const assignGroup = await fetch(`${h.baseUrl}/api/access/roles/sales/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group: 'GTM Team' }),
    });
    expect(assignGroup.status).toBe(403);
    const removeMember = await fetch(
      `${h.baseUrl}/api/access/roles/sales/members/${encodeURIComponent('felix@example.com')}`,
      { method: 'DELETE' },
    );
    expect(removeMember.status).toBe(403);
    const unassignGroup = await fetch(
      `${h.baseUrl}/api/access/roles/sales/groups/${encodeURIComponent('GTM Team')}`,
      { method: 'DELETE' },
    );
    expect(unassignGroup.status).toBe(403);
    const convert = await fetch(`${h.baseUrl}/api/access/roles/sales/convert-to-group`, {
      method: 'POST',
    });
    expect(convert.status).toBe(403);
  });

  it('role CRUD endpoints are GONE: create/rename/delete answer 404 even for admins', async () => {
    const h = await makeHarness();
    server = h.server;
    const created = await fetch(`${h.baseUrl}/api/access/roles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Marketing' }),
    });
    expect(created.status).toBe(404);
    const renamed = await fetch(`${h.baseUrl}/api/access/roles/sales`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newDisplayName: 'Sales Team' }),
    });
    expect(renamed.status).toBe(404);
    const deleted = await fetch(`${h.baseUrl}/api/access/roles/sales`, { method: 'DELETE' });
    expect(deleted.status).toBe(404);
    // The roster is untouched by the dead endpoints.
    const roster = await fetch(`${h.baseUrl}/api/access/roles`);
    const body = (await roster.json()) as { roles: { canonical: string }[] };
    expect(body.roles.map((r) => r.canonical)).toEqual(['admin', 'sales', 'create spaces']);
  });

  it('the roles health check and the recover action are gone (404)', async () => {
    const h = await makeHarness();
    server = h.server;
    expect((await fetch(`${h.baseUrl}/api/access/roles/health`)).status).toBe(404);
    expect((await fetch(`${h.baseUrl}/api/access/roles/recover`, { method: 'POST' })).status).toBe(404);
  });

  it('removing own Admin membership → 409 { kind: self-admin-removal }', async () => {
    const h = await makeHarness();
    server = h.server;
    // Razvan removing himself while Juan remains is the self case.
    const res = await fetch(
      `${h.baseUrl}/api/access/roles/admin/members/${encodeURIComponent('razvan@bevel.software')}`,
      { method: 'DELETE' },
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as { kind?: string };
    expect(body.kind).toBe('self-admin-removal');
  });

  it('add a member to an existing (legacy) role → 200 fresh roster', async () => {
    const h = await makeHarness();
    server = h.server;
    const add = await fetch(`${h.baseUrl}/api/access/roles/sales/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'mkt@example.com' }),
    });
    expect(add.status).toBe(200);
    const body = (await add.json()) as { roles: { canonical: string; members: string[] }[] };
    expect(body.roles.find((r) => r.canonical === 'sales')!.members).toContain('mkt@example.com');
  });

  // The invite's promotion (`ifActive`) reads whether the account is switched
  // off under the address's switch lock, not from the list the dialog read
  // before the send.
  async function addAdmin(baseUrl: string, body: unknown) {
    return fetch(`${baseUrl}/api/access/roles/admin/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('ifActive refuses a switched-off account (409 deactivated) and writes nothing', async () => {
    const h = await makeHarness();
    server = h.server;
    const res = await addAdmin(h.baseUrl, { email: 'Off@Example.com', ifActive: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'This account is switched off', kind: 'deactivated' });
    const roster = (await (await fetch(`${h.baseUrl}/api/access/roles`)).json()) as {
      roles: { canonical: string; members: string[] }[];
    };
    expect(roster.roles.find((r) => r.canonical === 'admin')!.members).not.toContain('off@example.com');
  });

  it('ifActive promotes a switched-on account, and one with no account yet', async () => {
    const h = await makeHarness();
    server = h.server;
    expect((await addAdmin(h.baseUrl, { email: 'on@example.com', ifActive: true })).status).toBe(200);
    const res = await addAdmin(h.baseUrl, { email: 'new@example.com', ifActive: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roles: { canonical: string; members: string[] }[] };
    expect(body.roles.find((r) => r.canonical === 'admin')!.members).toEqual(
      expect.arrayContaining(['on@example.com', 'new@example.com']),
    );
  });

  // Every switch-off (and an account created switched off) takes the same
  // lock first; see account-deactivation.test for that side.
  it.each([
    ['an existing account', 'On@Example.com', 'on@example.com'],
    ['an address with no account yet', 'new@example.com', 'new@example.com'],
  ])(
    'ifActive holds the address switch lock until the role is saved, for %s',
    async (_label, email, canonical) => {
      const h = await makeHarness();
      server = h.server;
      expect((await addAdmin(h.baseUrl, { email, ifActive: true })).status).toBe(200);
      expect(h.txLog).toEqual([
        'begin',
        `select set_config('lock_timeout', $1, true) ["15000"]`,
        `select pg_advisory_xact_lock(hashtext($1)) ["account-switch:${canonical}"]`,
        `end: ${canonical}`,
      ]);
    },
  );

  it('without ifActive, adding a switched-off account works as before', async () => {
    const h = await makeHarness();
    server = h.server;
    expect((await addAdmin(h.baseUrl, { email: 'off@example.com' })).status).toBe(200);
  });

  it('refuses a non-boolean ifActive (400)', async () => {
    const h = await makeHarness();
    server = h.server;
    for (const ifActive of ['true', 1, null]) {
      expect((await addAdmin(h.baseUrl, { email: 'on@example.com', ifActive })).status).toBe(400);
    }
  });
});
