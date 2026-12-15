/* eslint-disable @typescript-eslint/no-explicit-any -- the fake drizzle chain below is untyped by design, like its siblings */
import { describe, expect, it, vi } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { AgentAuditService, retentionDaysFrom } from '../agent-audit.service.js';
import { AuditPrincipalNotFoundError, InvalidCursorError, pagePrincipalId, parsePagePrincipalId } from '../audit.contract.js';
import type { Database } from '../../database/index.js';
import { agentConnections, externalApiKeys, oauthTokens } from '../../database/index.js';
import type { IExternalApiKeyService } from '../../tool-auth/index.js';

/**
 * The fake drizzle chain the other service tests use: every chainable method
 * returns the chain, the chain is thenable, and each `db.insert / select /
 * update / delete` pops the next queued result. `transaction` runs its
 * callback against the same fake, so queued results are consumed in order.
 * Every `where` predicate and `update` target is captured, so a test can pin
 * WHICH rows a statement addressed (see {@link render}), not just that it ran;
 * `orderBy` and `limit` too, since the fake applies neither and a test can
 * only pin WHICH row of several a read keeps by the clauses it sent.
 */
function makeFakeDb(queue: unknown[]) {
  const captured: { values: any[]; set: any[]; where: SQL[]; orderBy: SQL[][]; limit: number[]; updateTargets: unknown[] } = {
    values: [],
    set: [],
    where: [],
    orderBy: [],
    limit: [],
    updateTargets: [],
  };
  const counts = { insert: 0, select: 0, update: 0, delete: 0 };

  function nextChain() {
    const result = queue.shift();
    const chain: any = {};
    const passthrough = (recorder?: (args: any[]) => void) =>
      vi.fn((...args: any[]) => {
        recorder?.(args);
        return chain;
      });
    chain.values = passthrough((a) => captured.values.push(a[0]));
    chain.set = passthrough((a) => captured.set.push(a[0]));
    chain.where = passthrough((a) => captured.where.push(a[0]));
    chain.limit = passthrough((a) => captured.limit.push(a[0]));
    chain.innerJoin = passthrough();
    chain.from = passthrough();
    chain.orderBy = passthrough((a) => captured.orderBy.push(a));
    chain.groupBy = passthrough();
    chain.returning = passthrough();
    chain.then = (onF: any, onR: any) => Promise.resolve(result).then(onF, onR);
    return chain;
  }

  const db: any = {
    insert: vi.fn(() => (counts.insert++, nextChain())),
    select: vi.fn(() => (counts.select++, nextChain())),
    update: vi.fn((table: unknown) => (counts.update++, captured.updateTargets.push(table), nextChain())),
    delete: vi.fn(() => (counts.delete++, nextChain())),
    transaction: vi.fn((fn: (tx: any) => Promise<unknown>) => fn(db)),
  };
  return { db: db as Database, captured, counts };
}

/** A captured predicate as the SQL it would send, with its parameters. */
function render(fragment: SQL | undefined): { sql: string; params: unknown[] } {
  if (!fragment) return { sql: '', params: [] };
  const q = new PgDialect().sqlToQuery(fragment);
  return { sql: q.sql, params: q.params };
}

const ALICE = { id: 'u-alice', email: 'alice@example.com', name: 'Alice' };
const BOB = { id: 'u-bob', email: 'bob@example.com', name: 'Bob' };
const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 8, 23, 12, 0, 0);

const key = (over: object) => ({
  id: 'k-1',
  label: 'CI pipeline',
  kind: 'key',
  createdAt: NOW - 10 * DAY,
  lastUsedAt: NOW - DAY,
  revokedAt: null,
  revokedBy: null,
  ...over,
});
const connection = (over: object) => ({
  id: 'c-1',
  userId: ALICE.id,
  clientId: 'client-claude',
  clientName: 'Claude',
  connectedAt: new Date(NOW - 5 * DAY),
  lastUsedAt: new Date(NOW - 60_000),
  revokedAt: null,
  revokedBy: null,
  ...over,
});

function makeService(
  queue: unknown[],
  keys: Partial<IExternalApiKeyService> = {},
  retention: number | null = 90,
  bots?: ConstructorParameters<typeof AgentAuditService>[4],
) {
  const fake = makeFakeDb(queue);
  const keyService = {
    listForUser: vi.fn(async () => []),
    listForDeployment: vi.fn(async () => []),
    ownerOf: vi.fn(async () => null),
    ...keys,
  } as unknown as IExternalApiKeyService;
  const service = new AgentAuditService(fake.db, keyService, () => retention, () => NOW, bots);
  return { service, ...fake, keyService };
}

/** Let the fire-and-forget insert (and whatever it schedules) settle. */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('AgentAuditService.record', () => {
  it('inserts the event with exactly one principal column set and never throws to the caller', async () => {
    const { service, captured } = makeService([undefined /* insert */]);
    service.record({
      userId: ALICE.id,
      principal: { kind: 'key', id: 'k-1' },
      kind: 'tool',
      manual: 'notion',
      name: 'search',
      outcome: 'ok',
      durationMs: 42,
      client: null,
    });
    await flush();
    expect(captured.values[0]).toMatchObject({
      userId: ALICE.id,
      keyId: 'k-1',
      connectionId: null,
      kind: 'tool',
      manual: 'notion',
      name: 'search',
      outcome: 'ok',
      durationMs: 42,
    });

    const agent = makeService([undefined]);
    agent.service.record({
      userId: ALICE.id,
      principal: { kind: 'agent', id: 'c-1' },
      kind: 'skill',
      manual: 'Plugins/Sales/rfi',
      name: 'rfi',
      outcome: 'ok',
      durationMs: null,
      client: null,
    });
    await flush();
    expect(agent.captured.values[0]).toMatchObject({ keyId: null, connectionId: 'c-1', kind: 'skill' });
  });

  it('stores the client a call was made with, and nulls when there is none', async () => {
    const { service, captured } = makeService([undefined /* insert */]);
    service.record({
      userId: ALICE.id,
      principal: { kind: 'key', id: 'k-1' },
      kind: 'tool',
      manual: 'notion',
      name: 'search',
      outcome: 'ok',
      durationMs: 42,
      client: { name: 'claude-code', version: '2.1.3' },
    });
    await flush();
    expect(captured.values[0]).toMatchObject({
      clientName: 'claude-code',
      clientVersion: '2.1.3',
    });

    // The request named no client (or the call came from a page): the two
    // columns are null, never a made-up value.
    const none = makeService([undefined]);
    none.service.record({
      userId: ALICE.id,
      principal: { kind: 'agent', id: 'c-1' },
      kind: 'capability',
      manual: null,
      name: 'ask',
      outcome: 'ok',
      durationMs: 1,
      client: null,
    });
    await flush();
    expect(none.captured.values[0]).toMatchObject({ clientName: null, clientVersion: null });
  });

  it('prunes past the retention window once per hour, not on every insert', async () => {
    const { service, counts } = makeService([undefined, undefined, undefined, undefined], {}, 30);
    const event = {
      userId: ALICE.id,
      principal: { kind: 'key' as const, id: 'k-1' },
      kind: 'capability' as const,
      manual: null,
      name: 'read_file',
      outcome: 'ok' as const,
      durationMs: 3,
      client: null,
    };
    service.record(event);
    await flush();
    expect(counts.delete).toBe(1); // the first insert sweeps
    service.record(event);
    await flush();
    expect(counts.delete).toBe(1); // the second, a moment later, does not
  });

  it('sweeps nothing on a deployment that keeps events forever', async () => {
    const { service, counts } = makeService([undefined], {}, null);
    service.record({
      userId: ALICE.id,
      principal: { kind: 'key', id: 'k-1' },
      kind: 'capability',
      manual: null,
      name: 'read_file',
      outcome: 'ok',
      durationMs: 3,
      client: null,
    });
    await flush();
    expect(counts.delete).toBe(0);
  });

  it('swallows an insert failure (logged), so a tool result never fails over its bookkeeping', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service } = makeService([Promise.reject(new Error('db down'))]);
    expect(() =>
      service.record({
        userId: ALICE.id,
        principal: { kind: 'key', id: 'k-1' },
        kind: 'capability',
        manual: null,
        name: 'ask',
        outcome: 'ok',
        durationMs: 1,
        client: null,
      }),
    ).not.toThrow();
    await flush();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

/**
 * The last client a principal reported, stored on its row: written only when
 * the value changed (a plain tool call must not pay an update). It is the
 * principal summary's "last seen with" — never written into an event. Never
 * on the caller's path, and never a throw — like the recording it sits beside.
 */
describe('AgentAuditService — the last reported client on a principal', () => {
  it('stores the first client a key reports', async () => {
    // One conditional UPDATE, no read first: the row itself decides. The
    // key's row exists (the key is live, or the Audit log would not be
    // asking about it) but has reported no client yet — both columns null —
    // so both IS DISTINCT FROM comparisons hold and the write lands.
    const { service, captured, counts } = makeService([undefined /* update */]);
    service.noteLastClient({ kind: 'key', id: 'k-1' }, { name: 'claude-code', version: '2.1.3' });
    await flush();
    expect(counts.update).toBe(1);
    expect(counts.select).toBe(0);
    expect(captured.updateTargets).toEqual([externalApiKeys]);
    expect(captured.set[0]).toEqual({ lastClientName: 'claude-code', lastClientVersion: '2.1.3' });
    const where = render(captured.where[0]);
    expect(where.params).toEqual(['k-1', 'claude-code', '2.1.3']);
    expect(where.sql).toContain('"api_tokens"."id"');
    expect(where.sql.match(/is distinct from/g)).toHaveLength(2);
  });

  it("stores an agent connection's client on the connection row", async () => {
    const { service, captured, counts } = makeService([undefined /* update */]);
    service.noteLastClient({ kind: 'agent', id: 'c-1' }, { name: 'cursor', version: null });
    await flush();
    expect(counts.update).toBe(1);
    expect(captured.updateTargets).toEqual([agentConnections]);
    expect(captured.set[0]).toEqual({ lastClientName: 'cursor', lastClientVersion: null });
    expect(render(captured.where[0]).sql).toContain('"agent_connections"."id"');
  });

  it('lets the row refuse an unchanged client: the update matches only a principal whose stored client differs', async () => {
    // The row decides, not a read here: a client equal to the stored one
    // satisfies neither IS DISTINCT FROM, so the database writes nothing —
    // and a plain tool call between two handshakes pays no write.
    const { service, captured } = makeService([undefined /* update */]);
    service.noteLastClient({ kind: 'key', id: 'k-1' }, { name: 'claude-code', version: '2.1.3' });
    await flush();
    const where = render(captured.where[0]);
    expect(where.sql).toContain('"api_tokens"."last_client_name" is distinct from');
    expect(where.sql).toContain('"api_tokens"."last_client_version" is distinct from');
    expect(where.params).toContain('claude-code');
    // The two clauses join with OR: a version-only change differs from the
    // stored client on one clause and must still write. An AND would refuse
    // it and freeze the stored version forever.
    expect(where.sql).toMatch(/last_client_name" is distinct from \$2 or/);
  });

  it('overwrites a changed client', async () => {
    const { service, captured, counts } = makeService([undefined /* update */]);
    service.noteLastClient({ kind: 'key', id: 'k-1' }, { name: 'pi', version: '0.52.0' });
    await flush();
    expect(counts.update).toBe(1);
    expect(captured.set[0]).toEqual({ lastClientName: 'pi', lastClientVersion: '0.52.0' });
  });

  it('matches nothing for a principal that is gone: the update pins its row by id', async () => {
    const { service, captured } = makeService([undefined /* update */]);
    service.noteLastClient({ kind: 'key', id: 'k-gone' }, { name: 'pi', version: null });
    await flush();
    const where = render(captured.where[0]);
    expect(where.params[0]).toBe('k-gone');
    expect(where.sql).toContain('"api_tokens"."id"');
  });

  it('never throws, so a reporting failure cannot reach the call that reported', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const writeFails = makeService([Promise.reject(new Error('db down'))]);
    expect(() => writeFails.service.noteLastClient({ kind: 'key', id: 'k-1' }, { name: 'pi', version: null })).not.toThrow();
    await flush();
    expect(writeFails.counts.update).toBe(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('AgentAuditService.listPrincipals', () => {
  it("lists a person's keys and agents with event counts, live first, most recently used first", async () => {
    const { service } = makeService(
      [
        // keysForUser: the user row
        [ALICE],
        // connections joined with users
        [
          { connection: connection({ id: 'c-old', revokedAt: new Date(NOW - DAY), revokedBy: 'owner', lastUsedAt: new Date(NOW) }), user: ALICE },
          { connection: connection({ id: 'c-1' }), user: ALICE },
        ],
        // event counts
        [
          { keyId: 'k-1', connectionId: null, n: 7 },
          { keyId: null, connectionId: 'c-1', n: 3 },
        ],
        // pages
        [],
      ],
      { listForUser: vi.fn(async () => [key({ lastUsedAt: NOW - 2 * DAY })]) },
    );

    const rows = await service.listPrincipals({ userId: ALICE.id });

    expect(rows.map((r) => `${r.kind}:${r.id}`)).toEqual(['agent:c-1', 'key:k-1', 'agent:c-old']);
    expect(rows[0]).toMatchObject({ label: 'Claude', eventCount: 3, user: ALICE, revokedAt: null });
    expect(rows[1]).toMatchObject({ label: 'CI pipeline', keyKind: 'key', eventCount: 7, user: ALICE });
    // The revoked one sinks, still carrying who ended it and its (zero) count.
    expect(rows[2]).toMatchObject({ revokedBy: 'owner', eventCount: 0 });
  });

  it('lists every account for the deployment, grouped by owner email', async () => {
    const { service, keyService } = makeService(
      [
        [{ connection: connection({ id: 'c-bob', userId: BOB.id }), user: BOB }],
        [],
        [],
      ],
      { listForDeployment: vi.fn(async () => [{ ...key({}), user: ALICE }]) },
    );

    const rows = await service.listPrincipals('all');

    expect(rows.map((r) => r.user.email)).toEqual(['alice@example.com', 'bob@example.com']);
    expect((keyService.listForDeployment as any)).toHaveBeenCalled();
    expect((keyService.listForUser as any)).not.toHaveBeenCalled();
  });

  it('carries the last reported client of a key and of an agent connection, revoked or not, and none for a page', async () => {
    const { service } = makeService(
      [
        // keysForUser reads the user row from the database first
        [ALICE],
        // connections joined with users — a revoked one among them
        [
          { connection: connection({ id: 'c-revoked', revokedAt: new Date(NOW - DAY), revokedBy: 'admin', lastClientName: 'pi', lastClientVersion: '0.52.0' }), user: ALICE },
          { connection: connection({ id: 'c-1' }), user: ALICE },
        ],
        [],
        // pages
        [
          {
            userId: ALICE.id,
            pagePath: 'Dashboards/Roadmap.html',
            n: 1,
            first: new Date(NOW - DAY),
            last: new Date(NOW - DAY),
            user: ALICE,
          },
        ],
      ],
      { listForUser: vi.fn(async () => [key({ lastClient: { name: 'claude-code', version: '2.1.3' } })]) },
    );

    const rows = await service.listPrincipals({ userId: ALICE.id });

    expect(rows.find((r) => r.kind === 'key')).toMatchObject({
      lastClient: { name: 'claude-code', version: '2.1.3' },
    });
    expect(rows.find((r) => r.id === 'c-revoked')).toMatchObject({
      revokedBy: 'admin',
      lastClient: { name: 'pi', version: '0.52.0' },
    });
    // A connection that reported nothing, and a page (which is not a client's
    // principal): no client to show.
    expect(rows.find((r) => r.id === 'c-1')?.lastClient ?? null).toBeNull();
    expect(rows.find((r) => r.kind === 'page')).not.toHaveProperty('lastClient');
  });

  it('gives each key and agent the connectedAs of its own choice, judged in one look at the bots, in a mixed list', async () => {
    const resolveConnections = vi.fn(async (items: readonly { choice: { botUserId: string | null; agentPath: string | null } }[]) =>
      items.map(({ choice }) =>
        choice.botUserId === 'u-ops'
          ? ({ kind: 'bot', actor: { id: 'u-ops', email: 'ops@agent.hexis' }, madeBy: ALICE, bot: { id: 'ops', name: 'Ops' }, platformTools: null } as const)
          : choice.agentPath
            ? ({ kind: 'unavailable', bot: { id: choice.agentPath, name: choice.agentPath }, sentence: 's', reason: 'you may no longer edit this bot' } as const)
            : ({ kind: 'myself' } as const),
      ),
    );
    const { service } = makeService(
      [
        [ALICE],
        [
          { connection: connection({ id: 'c-1' }), user: ALICE },
          { connection: connection({ id: 'c-legacy', agentPath: 'Agents/ops.md', lastUsedAt: new Date(NOW - 120_000) }), user: ALICE },
        ],
        [],
        [],
      ],
      { listForUser: vi.fn(async () => [key({ id: 'k-bot', botUserId: 'u-ops' }), key({ id: 'k-me', lastUsedAt: NOW - 3 * DAY })]) },
      90,
      { resolveConnections },
    );

    const rows = await service.listPrincipals({ userId: ALICE.id });

    expect(resolveConnections).toHaveBeenCalledTimes(1);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get('k-bot')).toMatchObject({ connectedAs: { kind: 'bot', name: 'Ops', stopped: null } });
    expect(byId.get('k-me')).toMatchObject({ connectedAs: { kind: 'myself' } });
    expect(byId.get('c-1')).toMatchObject({ connectedAs: { kind: 'myself' } });
    expect(byId.get('c-legacy')).toMatchObject({
      connectedAs: { kind: 'bot', name: 'Agents/ops.md', stopped: 'you may no longer edit this bot' },
    });
  });
});

describe('AgentAuditService: last used is the last recorded call', () => {
  // The stamps move on every signed-in request and token refresh, which a
  // client sends whenever a chat opens even when it calls nothing. Only a
  // recorded event says the agent was used.
  const FOUR_DAYS_AGO = NOW - 4 * DAY;

  function listWith(over: { connections?: unknown[]; keys?: unknown[]; events?: unknown[] }) {
    return makeService(
      [[ALICE], over.connections ?? [], over.events ?? [], []],
      { listForUser: vi.fn(async () => over.keys ?? []) },
    ).service.listPrincipals({ userId: ALICE.id });
  }

  it("an agent connection whose stamp is newer than its newest event lists the event's instant", async () => {
    const [row] = await listWith({
      connections: [{ connection: connection({ id: 'c-1', lastUsedAt: new Date(NOW - 60 * 60_000) }), user: ALICE }],
      events: [{ keyId: null, connectionId: 'c-1', n: 21, last: new Date(FOUR_DAYS_AGO) }],
    });
    expect(row).toMatchObject({ kind: 'agent', id: 'c-1', eventCount: 21, lastUsedAt: FOUR_DAYS_AGO });
  });

  it('an agent connection with a stamp but no events lists null', async () => {
    const [row] = await listWith({
      connections: [{ connection: connection({ id: 'c-1', lastUsedAt: new Date(NOW - 60_000) }), user: ALICE }],
    });
    expect(row).toMatchObject({ kind: 'agent', id: 'c-1', eventCount: 0, lastUsedAt: null });
  });

  it("a key whose stamp is newer than its newest event lists the event's instant", async () => {
    const [row] = await listWith({
      keys: [key({ id: 'k-1', lastUsedAt: NOW - 60_000 })],
      events: [{ keyId: 'k-1', connectionId: null, n: 2, last: new Date(FOUR_DAYS_AGO) }],
    });
    expect(row).toMatchObject({ kind: 'key', id: 'k-1', eventCount: 2, lastUsedAt: FOUR_DAYS_AGO });
  });

  it('a key with a stamp but no events lists null', async () => {
    const [row] = await listWith({ keys: [key({ id: 'k-1', lastUsedAt: NOW - 60_000 })] });
    expect(row).toMatchObject({ kind: 'key', id: 'k-1', eventCount: 0, lastUsedAt: null });
  });

  it('orders by the newest event, not by the stamp', async () => {
    const rows = await listWith({
      connections: [
        // Stamped a minute ago, last called four days ago.
        { connection: connection({ id: 'c-chatty', lastUsedAt: new Date(NOW - 60_000) }), user: ALICE },
        // Stamped two days ago, last called two days ago.
        { connection: connection({ id: 'c-busy', lastUsedAt: new Date(NOW - 2 * DAY) }), user: ALICE },
      ],
      keys: [key({ id: 'k-1', lastUsedAt: NOW - 30_000 })],
      events: [
        { keyId: null, connectionId: 'c-chatty', n: 5, last: new Date(FOUR_DAYS_AGO) },
        { keyId: null, connectionId: 'c-busy', n: 9, last: new Date(NOW - 2 * DAY) },
        { keyId: 'k-1', connectionId: null, n: 1, last: new Date(NOW - 3 * DAY) },
      ],
    });
    expect(rows.map((r) => r.id)).toEqual(['c-busy', 'k-1', 'c-chatty']);
  });

  it("lastCalls answers each named key's newest event, the instant the list shows, and reads no other events", async () => {
    const events = [
      { keyId: 'k-1', connectionId: null, n: 2, last: new Date(FOUR_DAYS_AGO) },
      { keyId: 'k-2', connectionId: null, n: 1, last: new Date(NOW - DAY) },
      // A connection's and a page's events are not a key's: never answered.
      { keyId: null, connectionId: 'c-1', n: 3, last: new Date(NOW - DAY) },
      { keyId: null, connectionId: null, n: 4, last: new Date(NOW) },
    ];
    const { service, captured } = makeService([events]);
    const last = await service.lastCalls(ALICE.id, ['k-1', 'k-2']);
    // A Map compares by its entries, whatever order the database grouped them in.
    expect(last).toEqual(
      new Map([
        ['k-1', FOUR_DAYS_AGO],
        ['k-2', NOW - DAY],
      ]),
    );
    // Only the asking person's events of the named keys are read, not their whole history.
    expect(render(captured.where[0])).toEqual({
      sql: '("agent_events"."user_id" = $1 and "agent_events"."key_id" in ($2, $3))',
      params: [ALICE.id, 'k-1', 'k-2'],
    });

    const rows = await listWith({
      keys: [key({ id: 'k-1' }), key({ id: 'k-2' })],
      events,
    });
    for (const row of rows) expect(row.lastUsedAt).toBe(last.get(row.id));
  });

  it('lastCalls with no keys answers nothing and reads nothing', async () => {
    const { service, captured } = makeService([]);
    expect(await service.lastCalls(ALICE.id, [])).toEqual(new Map());
    expect(captured.where).toHaveLength(0);
  });
});

describe('AgentAuditService — a page as a principal', () => {
  const ALICE_ID = '11111111-1111-4111-8111-111111111111';
  const PAGE = 'Dashboards/Roadmap.html';

  it("records a page's call under its path, with neither a key nor a connection", async () => {
    const { service, captured } = makeService([undefined]);
    service.record({
      userId: ALICE_ID,
      principal: { kind: 'page', path: PAGE },
      kind: 'capability',
      manual: null,
      name: 'edit_file',
      outcome: 'refused',
      durationMs: null,
      client: null,
    });
    await flush();
    expect(captured.values[0]).toMatchObject({
      userId: ALICE_ID,
      keyId: null,
      connectionId: null,
      pagePath: PAGE,
      name: 'edit_file',
      outcome: 'refused',
    });
  });

  it('lists each page a person opened as a row of its own, labelled by its path, never revocable', async () => {
    const { service } = makeService([
      [{ ...ALICE, id: ALICE_ID }],
      [],
      [],
      [
        {
          userId: ALICE_ID,
          pagePath: PAGE,
          n: 4,
          first: new Date(NOW - DAY),
          last: new Date(NOW - 60_000),
          user: { ...ALICE, id: ALICE_ID },
        },
      ],
    ]);
    const rows = await service.listPrincipals({ userId: ALICE_ID });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'page',
      id: pagePrincipalId(ALICE_ID, PAGE),
      label: PAGE,
      eventCount: 4,
      createdAt: NOW - DAY,
      lastUsedAt: NOW - 60_000,
      revokedAt: null,
    });
  });

  it("reads a page's events by its person and path, and owns it by that person", async () => {
    const id = pagePrincipalId(ALICE_ID, PAGE);
    expect(parsePagePrincipalId(id)).toEqual({ userId: ALICE_ID, path: PAGE });

    const events = makeService([[], [{ total: 0 }]]);
    await events.service.listEvents({ kind: 'page', id }, { limit: 10 });
    expect(render(events.captured.where[0]).params).toEqual([ALICE_ID, PAGE]);

    const owned = makeService([[{ id: 'e-1' }]]);
    await expect(owned.service.ownerOf({ kind: 'page', id })).resolves.toBe(ALICE_ID);
    const never = makeService([[]]);
    await expect(never.service.ownerOf({ kind: 'page', id })).resolves.toBeNull();
    // An id that names no person and path is no page, without asking the database.
    const bogus = makeService([]);
    await expect(bogus.service.ownerOf({ kind: 'page', id: 'not-a-page' })).resolves.toBeNull();
    expect(bogus.counts.select).toBe(0);
  });
});

describe('AgentAuditService.listEvents', () => {
  const eventId = (i: number) => `00000000-0000-4000-8000-00000000000${i}`;
  const eventRow = (i: number) => ({
    id: eventId(i),
    kind: 'capability',
    manual: null,
    name: `tool-${i}`,
    outcome: 'ok',
    at: new Date(NOW - i * 1000),
  });

  it('pages newest first with a keyset cursor and reports the total', async () => {
    const { service, captured } = makeService([
      [eventRow(1), eventRow(2), eventRow(3)] /* limit 2 → 3 rows means more */,
      [{ total: 12 }],
    ]);

    const page = await service.listEvents({ kind: 'key', id: 'k-1' }, { limit: 2 });

    expect(page.events.map((e) => e.id)).toEqual([eventId(1), eventId(2)]);
    expect(page.events[0]).toMatchObject({ kind: 'capability', name: 'tool-1', outcome: 'ok', at: NOW - 1000 });
    expect(page.total).toBe(12);
    expect(page.nextCursor).toBe(`${NOW - 2000}.${eventId(2)}`);
    // The page and the total both read THIS principal's rows and nobody else's.
    expect(render(captured.where[0]).params).toEqual(['k-1']);
    expect(render(captured.where[1]).params).toEqual(['k-1']);

    // A cursor page counts nothing: the reader holds the first page's total.
    const last = makeService([[eventRow(3)]]);
    const tail = await last.service.listEvents({ kind: 'key', id: 'k-1' }, { before: page.nextCursor!, limit: 2 });
    expect(tail.events.map((e) => e.id)).toEqual([eventId(3)]);
    expect(tail.nextCursor).toBeNull();
    expect(tail.total).toBeNull();
    expect(last.counts.select).toBe(1);
    // The cursor became the keyset predicate: strictly older, or the same
    // instant and a smaller id.
    const after = render(last.captured.where[0]);
    expect(after.sql).toMatch(/"at" < \$2 or \("agent_events"."at" = \$3 and "agent_events"."id" < \$4\)/);
    // The instant rides twice (strictly-older, and same-instant) as whatever
    // the driver spells a timestamp as; the id is the cursor's own.
    expect(after.params[0]).toBe('k-1');
    expect(after.params[1]).toEqual(after.params[2]);
    expect(new Date(after.params[1] as string | Date).getTime()).toBe(NOW - 2000);
    expect(after.params[3]).toBe(eventId(2));
  });

  it('refuses a cursor it did not issue instead of sending it to the database', async () => {
    const { service, counts } = makeService([]);
    for (const before of ['123.bad', 'notanumber.' + eventId(1), '1e5.' + eventId(1), eventId(1)]) {
      await expect(service.listEvents({ kind: 'key', id: 'k-1' }, { before, limit: 2 })).rejects.toBeInstanceOf(
        InvalidCursorError,
      );
    }
    expect(counts.select).toBe(0);
  });

  it('returns the client a row was recorded with, and null for a row recorded before this change', async () => {
    const withClient = makeService([
      [
        {
          ...eventRow(1),
          clientName: 'codex-mcp-client',
          clientVersion: '0.9.0',
        },
        eventRow(2), // an old row: the columns did not exist when it was written
      ],
      [{ total: 2 }],
    ]);
    const page = await withClient.service.listEvents({ kind: 'key', id: 'k-1' }, { limit: 10 });
    expect(page.events[0].client).toEqual({ name: 'codex-mcp-client', version: '0.9.0' });
    expect(page.events[1].client).toBeNull();
  });
});

describe('AgentAuditService.ownerOf', () => {
  it('answers for a key through the key service, and for an agent from its connection row', async () => {
    const { service, keyService } = makeService([[{ userId: BOB.id }]], { ownerOf: vi.fn(async () => ALICE.id) });
    await expect(service.ownerOf({ kind: 'key', id: 'k-1' })).resolves.toBe(ALICE.id);
    expect(keyService.ownerOf).toHaveBeenCalledWith('k-1');
    await expect(service.ownerOf({ kind: 'agent', id: 'c-1' })).resolves.toBe(BOB.id);
  });
});

describe('AgentAuditService.revokeConnection', () => {
  it('marks the connection revoked by whom, and revokes every live token it holds', async () => {
    const { service, captured } = makeService([
      [{ id: 'c-1' }] /* connection update.returning */,
      undefined /* tokens update */,
    ]);

    await service.revokeConnection('c-1', 'admin');

    expect(captured.updateTargets).toEqual([agentConnections, oauthTokens]);
    expect(captured.set[0]).toMatchObject({ revokedBy: 'admin' });
    expect(captured.set[0].revokedAt).toBeInstanceOf(Date);
    expect(captured.set[1].revokedAt).toBeInstanceOf(Date);
    // An admin's revoke is unscoped by owner, and touches only a LIVE connection…
    const connection = render(captured.where[0]);
    expect(connection.sql).toMatch(/"agent_connections"."id" = \$1 and "agent_connections"."revoked_at" is null/);
    expect(connection.params).toEqual(['c-1']);
    // …and exactly its own live tokens, never another connection's.
    const tokens = render(captured.where[1]);
    expect(tokens.sql).toMatch(/"oauth_tokens"."connection_id" = \$1 and "oauth_tokens"."revoked_at" is null/);
    expect(tokens.params).toEqual(['c-1']);
  });

  it("scopes an owner's revoke to their own connections", async () => {
    const { service, captured } = makeService([[{ id: 'c-1' }], undefined]);
    await service.revokeConnection('c-1', 'owner', ALICE.id);
    const connection = render(captured.where[0]);
    expect(connection.sql).toMatch(/"agent_connections"."user_id" = \$2/);
    expect(connection.params).toEqual(['c-1', ALICE.id]);
    expect(captured.set[0]).toMatchObject({ revokedBy: 'owner' });
  });

  it('is idempotent on an already-revoked connection and throws for one out of scope', async () => {
    const already = makeService([[] /* nothing live */, [{ id: 'c-1' }] /* but it exists */]);
    await expect(already.service.revokeConnection('c-1', 'owner', ALICE.id)).resolves.toBeUndefined();
    expect(already.counts.update).toBe(1); // no token revoke on a no-op
    // The existence probe carries the SAME owner scope as the revoke itself.
    expect(render(already.captured.where[1]).params).toEqual(['c-1', ALICE.id]);

    const foreign = makeService([[], []]);
    await expect(foreign.service.revokeConnection('c-1', 'owner', BOB.id)).rejects.toBeInstanceOf(
      AuditPrincipalNotFoundError,
    );
  });
});

/**
 * The onboarding's "is your agent connected yet?". The page polls it, so the
 * contract worth pinning is what it reads (one person's LIVE, USED rows of
 * each kind — never the event log) and how the two kinds are combined.
 */
describe('AgentAuditService.lastAgentUse', () => {
  it('answers null when neither an agent connection nor a key has been used', async () => {
    const { service, counts } = makeService([[] /* connections */, [] /* keys */]);
    await expect(service.lastAgentUse(ALICE.id)).resolves.toBeNull();
    expect(counts.select).toBe(2);
  });

  it("reads only the caller's live, used rows of each kind", async () => {
    const { service, captured } = makeService([[], []]);
    await service.lastAgentUse(ALICE.id);
    const [connections, keys] = captured.where.map(render);
    expect(connections!.sql).toContain('"agent_connections"."user_id" = $1');
    expect(connections!.sql).toContain('"agent_connections"."revoked_at" is null');
    expect(connections!.sql).toContain('"agent_connections"."last_used_at" is not null');
    expect(connections!.params).toEqual([ALICE.id]);
    expect(keys!.sql).toContain('"api_tokens"."user_id" = $1');
    expect(keys!.sql).toContain('"api_tokens"."revoked_at" is null');
    expect(keys!.sql).toContain('"api_tokens"."last_used_at" is not null');
    expect(keys!.params).toEqual([ALICE.id]);
  });

  it('keeps the most recently used row of each kind, of however many a person has', async () => {
    // The fake neither sorts nor limits, so what is pinned is what each read
    // asks the database for: newest use first, one row.
    const { service, captured } = makeService([[], []]);
    await service.lastAgentUse(ALICE.id);
    expect(captured.orderBy.map((clauses) => clauses.map((c) => render(c).sql))).toEqual([
      ['"agent_connections"."last_used_at" desc'],
      ['"api_tokens"."last_used_at" desc'],
    ]);
    expect(captured.limit).toEqual([1, 1]);
  });

  it("names an agent connection by its client, and an unnamed one as such", async () => {
    const at = new Date(NOW - 60_000);
    const named = makeService([[{ client: 'Claude', at }], []]);
    await expect(named.service.lastAgentUse(ALICE.id)).resolves.toEqual({ at, client: 'Claude', kind: 'agent' });
    const unnamed = makeService([[{ client: null, at }], []]);
    await expect(unnamed.service.lastAgentUse(ALICE.id)).resolves.toEqual({ at, client: 'Unnamed agent', kind: 'agent' });
  });

  it('answers with the newer of the two when both kinds have been used', async () => {
    const older = new Date(NOW - DAY);
    const newer = new Date(NOW - 60_000);
    const keyNewer = makeService([[{ client: 'Claude', at: older }], [{ client: 'Laptop', at: newer }]]);
    await expect(keyNewer.service.lastAgentUse(ALICE.id)).resolves.toEqual({ at: newer, client: 'Laptop', kind: 'key' });
    const agentNewer = makeService([[{ client: 'Claude', at: newer }], [{ client: 'Laptop', at: older }]]);
    await expect(agentNewer.service.lastAgentUse(ALICE.id)).resolves.toEqual({ at: newer, client: 'Claude', kind: 'agent' });
  });
});

describe('retentionDaysFrom', () => {
  it('reads a positive whole number of days, and blank, zero or negative as forever', () => {
    expect(retentionDaysFrom('30')).toBe(30);
    expect(retentionDaysFrom(' 3650 ')).toBe(3650);
    expect(retentionDaysFrom('99999')).toBe(99999);
    expect(retentionDaysFrom('')).toBeNull();
    expect(retentionDaysFrom('0')).toBeNull();
    expect(retentionDaysFrom('-5')).toBeNull();
    // Not a window at all: kept forever too, and said once on the log.
    expect(retentionDaysFrom('1.5')).toBeNull();
    expect(retentionDaysFrom('lots')).toBeNull();
  });

  it('keeps forever a window longer than a date can reach back, so the pruner never builds an invalid cutoff', () => {
    expect(retentionDaysFrom('100000000')).toBe(100_000_000);
    expect(Number.isNaN(new Date(Date.now() - 100_000_000 * 24 * 60 * 60_000).getTime())).toBe(false);
    expect(retentionDaysFrom('100000001')).toBeNull();
    expect(retentionDaysFrom('9'.repeat(400))).toBeNull();
  });
});
