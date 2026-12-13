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

import type { IAccessControl } from '../access-control.interface.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { realAuthService, noBotAddresses } from '../../../__tests__/real-auth.js';
import type { VersionControlService } from '../../version-control/index.js';
import type { VersionControlEventBus } from '../../version-control/index.js';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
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

const ROLES = `roles:
  Admin:
    - razvan@bevel.software
    - juan@bevel.software
  Sales:
    - felix@example.com
`;

/** Temp workspace dirs to clean up after each test. */
const tmpDirs: string[] = [];

async function makeHarness(
  opts: { isAdmin?: boolean; switchOffOnRolesLock?: string } = {},
): Promise<{ server: Server; baseUrl: string; txLog: string[] }> {
  const isAdmin = opts.isAdmin ?? true;

  // Back the harness with a REAL temp workspace dir: the service's single-file
  // path writes through a real LockingFilesystem (LocalFilesystem → disk under
  // getWorkspacePath), so an in-memory map would never see the write. The repo
  // lives at <workspaceDir>/<KB>, mirroring production layout.
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-roles-routes-'));
  tmpDirs.push(workspaceDir);
  const repoDir = path.join(workspaceDir, KB);
  await fs.mkdir(repoDir, { recursive: true });
  await fs.writeFile(path.join(repoDir, 'roles.yaml'), ROLES, 'utf-8');

  // The roles routes gate on canWrite(..., 'roles.yaml'); the service reads the
  // real file and edits it, but for these route tests we only need GET + error
  // mapping, so a lightweight access stub backed by the real parser is enough.
  const { AccessControlService } = await import('../access-control.service.js');
  const realAccess = new AccessControlService(
    { getWorkspacePath: async () => workspaceDir, readFile: async () => ROLES } as unknown as WorkspaceService,
    KB,
    realDisk(),
  );
  const accessControl = {
    // Admin gate: the route's assertCanMutate calls canWrite('roles.yaml').
    canWrite: vi.fn(async () => isAdmin),
    eligibleWriters: vi.fn(async () => ({ roles: ['Admin'], users: [] })),
    invalidate: vi.fn(),
    filesChanged: vi.fn(),
    headMoved: vi.fn(),
    validateRolesYaml: (t: string) => realAccess.validateRolesYaml(t),
  } as unknown as IAccessControl;

  const resolve = (wsRel: string) => path.join(workspaceDir, wsRel);
  // Workspace-rooted file tree (paths workspace-relative, skipping `.git`) — the
  // candidate source getRoster's reference scan walks. No `.md` in this fixture,
  // so the scan finds nothing, which is what these route tests expect.
  const buildTree = async (absDir: string): Promise<FileTreeEntry> => {
    const rel = path.relative(workspaceDir, absDir).replace(/\\/g, '/');
    const children: FileTreeEntry[] = [];
    for (const e of await fs.readdir(absDir, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const childAbs = path.join(absDir, e.name);
      if (e.isDirectory()) children.push(await buildTree(childAbs));
      else if (e.isFile()) {
        children.push({
          name: e.name,
          relativePath: path.relative(workspaceDir, childAbs).replace(/\\/g, '/'),
          type: 'file',
        });
      }
    }
    return { name: path.basename(absDir), relativePath: rel || '.', type: 'directory', children };
  };
  const workspaceService = {
    withPathTurn: async (_id: string, _p: string, op: () => Promise<unknown>) => op(),
    getOrCreateForBranch: vi.fn(async () => ({})),
    getWorkspacePath: vi.fn(async () => workspaceDir),
    listFiles: vi.fn(async () => buildTree(workspaceDir)),
    readFile: vi.fn(async (_id: string, wsRel: string) => fs.readFile(resolve(wsRel), 'utf-8')),
    writeFile: vi.fn(async (_id: string, wsRel: string, c: string) => {
      await fs.mkdir(path.dirname(resolve(wsRel)), { recursive: true });
      await fs.writeFile(resolve(wsRel), c, 'utf-8');
    }),
  } as unknown as WorkspaceService;

  // Lock holder tracked so the service's getLock pre-check passes; the single-
  // file write itself lands on disk via LockingFilesystem → LocalFilesystem.
  // Strict per-path locks — a live row is contended even for the same user,
  // exactly like FileLockService (nesting bugs must fail here too).
  const locks = new Map<string, { id: string; name: string }>();
  const lockRow = (h: { id: string; name: string }) => ({ holderUserId: h.id, holderName: h.name });
  const versionControlService = {
    getLock: vi.fn(async (_w: string, _b: string, p: string) => {
      const h = locks.get(p);
      return h ? lockRow(h) : null;
    }),
    acquireLock: vi.fn(async (_w: string, _b: string, p: string, user: { id: string; name: string }) => {
      const h = locks.get(p);
      if (h) return { acquired: false, lock: lockRow(h) };
      // An account switched off while the promotion waited for the lock.
      if (p.endsWith('roles.yaml')) rolesLocked = true;
      locks.set(p, user);
      return { acquired: true, lock: lockRow(user) };
    }),
    releaseLock: vi.fn(async (_w: string, _b: string, p: string) => void locks.delete(p)),
    releaseLockNoCommit: vi.fn(async (_w: string, _b: string, p: string) => void locks.delete(p)),
    // Write-free: the lock-aware filesystem writes to disk; this just commits the
    // dirty tree. Not exercised by these route tests (no rename), but kept honest.
    commitChanges: vi.fn(async () => ({})),
  } as unknown as VersionControlService;

  const eventBus = { emit: vi.fn() } as unknown as VersionControlEventBus;
  const accounts = [
    { email: 'off@example.com', deactivatedAt: new Date('2026-09-01T00:00:00Z') },
    'on@example.com',
  ];
  const before = usersDbDouble(accounts);
  const after = usersDbDouble(
    accounts.map((a) =>
      a === opts.switchOffOnRolesLock ? { email: a, deactivatedAt: new Date('2026-10-10T00:00:00Z') } : a,
    ),
  );
  let rolesLocked = false;
  const current = () => (rolesLocked ? after : before);
  // What happened inside each users transaction, in order: the lock taken
  // with `execute` (rendered), and what roles.yaml held when it ended.
  const txLog: string[] = [];
  const rolesOnDisk = () => fs.readFile(path.join(repoDir, 'roles.yaml'), 'utf-8');
  const db = {
    select: () => current().select(),
    transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      txLog.push('begin');
      const tx = {
        execute: async (query: SQL) => {
          const { sql, params } = new PgDialect().sqlToQuery(query);
          txLog.push(`${sql} ${JSON.stringify(params)}`);
          return [];
        },
        select: () => current().select(),
      };
      try {
        return await cb(tx);
      } finally {
        const onDisk = await rolesOnDisk();
        txLog.push(`end: ${['on@example.com', 'new@example.com'].filter((e) => onDisk.includes(e)).join(', ') || 'none'}`);
      }
    },
  } as unknown as typeof before;

  // The real auth service over the same double, so the promotion's switch
  // lock and read run as they do in production (`whileSwitchedOn`).
  const authService = realAuthService(db, { jwtSecret: 'test', adminEmail: '', adminPassword: '', allowedEmailDomains: [] }, undefined, noBotAddresses);
  vi.spyOn(authService, 'getUserById').mockImplementation(async () => ADMIN);

  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    (req as unknown as { userId: string }).userId = ADMIN.id;
    next();
  });
  app.use('/api', createAccessRoutes(accessControl, workspaceService, authService, authService, versionControlService, eventBus, db, testKbContext({ kbDirName: KB }), realDisk()));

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

  it('a non-admin is refused on GET roster too — roster is admin-only (CodeRabbit)', async () => {
    const h = await makeHarness({ isAdmin: false });
    server = h.server;
    const res = await fetch(`${h.baseUrl}/api/access/roles`);
    expect(res.status).toBe(403);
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

  it('removing own last Admin membership → 409 { kind: self-admin-removal }', async () => {
    const h = await makeHarness();
    server = h.server;
    // Remove the OTHER admin first so razvan is the only one, then razvan
    // removing himself trips the last-member guard (422). To hit the 409
    // self-removal path we remove juan (razvan removing juan is not self) —
    // instead razvan removing himself while juan remains is the self case:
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
  // off inside the roles lock, not from the list the dialog read before the
  // send nor before the lock was waited for.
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

  it('ifActive reads the account once the roles lock is held: one switched off while it waited is refused', async () => {
    const h = await makeHarness({ switchOffOnRolesLock: 'on@example.com' });
    server = h.server;
    const res = await addAdmin(h.baseUrl, { email: 'on@example.com', ifActive: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'This account is switched off', kind: 'deactivated' });
    const roster = (await (await fetch(`${h.baseUrl}/api/access/roles`)).json()) as {
      roles: { canonical: string; members: string[] }[];
    };
    expect(roster.roles.find((r) => r.canonical === 'admin')!.members).not.toContain('on@example.com');
  });

  // Every switch-off (and an account created switched off) takes the same
  // lock first; see account-deactivation.test for that side.
  it.each([
    ['an existing account', 'On@Example.com', 'on@example.com'],
    ['an address with no account yet', 'new@example.com', 'new@example.com'],
  ])(
    'ifActive holds the address switch lock until roles.yaml is written, for %s',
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
