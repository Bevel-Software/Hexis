import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { sql } from 'drizzle-orm';
import { adminActions, users, type Database } from '../../database/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { AgentAuditService } from '../agent-audit.service.js';
import { createAuditRoutes } from '../audit.routes.js';
import type { AdminActionInput } from '../audit.contract.js';

/**
 * What admins did, on a real Postgres: recorded with the names as they were,
 * read newest first in pages of twenty, pruned with the Audit log's other
 * records, and readable by admins only. Skipped without `TEST_DATABASE_URL`.
 */

const DAY = 24 * 60 * 60_000;
const ADMIN = 'dana@example.com';
const MEMBER = 'member@example.com';

describe.skipIf(!PG_ADMIN_URL)('admin actions in the Audit log, on a real Postgres', () => {
  let db: Database;
  let close: () => Promise<void>;
  let server: Server;
  let base: string;
  let now = Date.UTC(2026, 11, 8, 12, 0, 0);
  let retention: number | null = null;
  let service: AgentAuditService;
  const ids: Record<string, string> = {};

  /** A fresh service: its hourly prune throttle starts over, as in a new process. */
  const freshService = () =>
    new AgentAuditService(
      db,
      { listForUser: async () => [], listForDeployment: async () => [], ownerOf: async () => null },
      () => retention,
      () => now,
    );

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('hexis_admin_actions'));
    for (const [email, name] of [
      [ADMIN, 'Dana Admin'],
      [MEMBER, 'Member'],
    ] as const) {
      const [row] = await db.insert(users).values({ email, emailBidx: email, name }).returning({ id: users.id });
      ids[email] = row!.id;
    }
    service = freshService();
    const app = express();
    app.use('/api', (req, _res, next) => {
      const who = req.header('x-test-user');
      if (who) {
        req.userEmail = who;
        req.userId = ids[who];
      }
      next();
    });
    const adminAccess = { isAdmin: async (email: string | undefined) => email === ADMIN };
    // The route reads through whichever service the test holds now; it uses nothing else of it.
    const audit = { listAdminActions: (page: { before?: string; limit: number }) => service.listAdminActions(page) };
    app.use('/api', createAuditRoutes(audit as unknown as AgentAuditService, { revoke: async () => {}, revokeAny: async () => {} }, adminAccess));
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    try {
      if (server) await new Promise((resolve) => server.close(resolve));
      if (close) await close();
    } finally {
      await dropScratchDatabases();
    }
  }, PG_TEST_TIMEOUT);

  beforeEach(async () => {
    await db.delete(adminActions);
    retention = null;
    now = Date.UTC(2026, 11, 8, 12, 0, 0);
    service = freshService();
  });

  const entry = (over: Partial<AdminActionInput> = {}): AdminActionInput => ({
    actorUserId: ids[ADMIN]!,
    action: 'app_registration.registered',
    target: { id: 'client-1', label: 'Acme Copilot' },
    ...over,
  });

  const get = (path: string, as: string | null = ADMIN) =>
    fetch(`${base}/api${path}`, { headers: as ? { 'x-test-user': as } : {} });

  it('reads the entries newest first, twenty at a time, with "more" while older ones exist', async () => {
    const start = now;
    for (let i = 0; i < 45; i++) {
      now = start + i * 60_000;
      await service.recordAdminAction(entry({ target: { id: `client-${i}`, label: `App ${i}` } }));
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    const pages: number[] = [];
    do {
      const res = await get(`/audit/admin-actions${cursor ? `?before=${encodeURIComponent(cursor)}` : ''}`);
      expect(res.status).toBe(200);
      const page = (await res.json()) as { actions: { target: string; at: number }[]; nextCursor: string | null };
      pages.push(page.actions.length);
      seen.push(...page.actions.map((a) => a.target));
      cursor = page.nextCursor;
    } while (cursor);
    expect(pages).toEqual([20, 20, 5]);
    expect(seen).toEqual(Array.from({ length: 45 }, (_, i) => `App ${44 - i}`));
  });

  it('pages correctly between entries recorded at the same instant', async () => {
    for (let i = 0; i < 3; i++) await service.recordAdminAction(entry({ target: { id: `c${i}`, label: `Same ${i}` } }));
    const first = await service.listAdminActions({ limit: 2 });
    const rest = await service.listAdminActions({ limit: 2, before: first.nextCursor! });
    const all = [...first.actions, ...rest.actions].map((a) => a.target);
    expect(all).toHaveLength(3);
    expect(new Set(all).size).toBe(3);
    expect(rest.nextCursor).toBeNull();
  });

  it('keeps the admin\'s and the registration\'s names as they were, after the account is removed', async () => {
    const [temp] = await db
      .insert(users)
      .values({ email: 'sam@example.com', emailBidx: 'sam@example.com', name: 'Sam Ops' })
      .returning({ id: users.id });
    await service.recordAdminAction(
      entry({ actorUserId: temp!.id, action: 'app_registration.removed', target: { id: 'gone', label: 'Old tenant' } }),
    );
    await db.delete(users).where(sql`${users.id} = ${temp!.id}`);
    const { actions } = await service.listAdminActions({ limit: 20 });
    expect(actions).toEqual([
      expect.objectContaining({ actor: 'Sam Ops', action: 'app_registration.removed', target: 'Old tenant' }),
    ]);
  });

  it("names the admin by address when they have no name, and the registration by its client ID when it has none", async () => {
    const [nameless] = await db
      .insert(users)
      .values({ email: 'nameless@example.com', emailBidx: 'nameless@example.com', name: '' })
      .returning({ id: users.id });
    await service.recordAdminAction(entry({ actorUserId: nameless!.id, target: { id: 'client-x', label: null } }));
    const { actions } = await service.listAdminActions({ limit: 20 });
    expect(actions[0]).toMatchObject({ actor: 'nameless@example.com', target: 'client-x' });
  });

  it('records nothing, and does not throw, for an admin with no account', async () => {
    await expect(
      service.recordAdminAction(entry({ actorUserId: '00000000-0000-4000-8000-000000000000' })),
    ).resolves.toBeUndefined();
    expect((await service.listAdminActions({ limit: 20 })).actions).toEqual([]);
  });

  it('removes entries older than the retention window with the next sweep, and keeps the rest', async () => {
    const today = now;
    now = today - 91 * DAY;
    await service.recordAdminAction(entry({ target: { id: 'old', label: 'From 91 days ago' } }));
    now = today - 89 * DAY;
    await service.recordAdminAction(entry({ target: { id: 'recent', label: 'From 89 days ago' } }));
    now = today;
    retention = 90;
    service = freshService();
    await service.recordAdminAction(entry({ target: { id: 'new', label: 'Today' } }));
    await expect.poll(async () => (await service.listAdminActions({ limit: 20 })).actions.map((a) => a.target)).toEqual([
      'Today',
      'From 89 days ago',
    ]);
  });

  it('keeps every entry when no retention window is set', async () => {
    const today = now;
    now = today - 4000 * DAY;
    await service.recordAdminAction(entry({ target: { id: 'ancient', label: 'Ancient' } }));
    now = today;
    service = freshService();
    await service.recordAdminAction(entry({ target: { id: 'new', label: 'Today' } }));
    // Give a sweep, were there one, its time to land.
    await new Promise((r) => setTimeout(r, 100));
    expect((await service.listAdminActions({ limit: 20 })).actions.map((a) => a.target)).toEqual(['Today', 'Ancient']);
  });

  it('refuses the entries to a member and to a request with no one signed in, and reads nothing for them', async () => {
    await service.recordAdminAction(entry());
    const member = await get('/audit/admin-actions', MEMBER);
    expect(member.status).toBe(403);
    expect(JSON.stringify(await member.json())).not.toContain('Acme');
    expect((await get('/audit/admin-actions', null)).status).toBe(403);
    expect((await get('/audit/admin-actions')).status).toBe(200);
  });

  it('answers a cursor it did not issue as the caller\'s mistake', async () => {
    expect((await get('/audit/admin-actions?before=nonsense')).status).toBe(400);
  });
});
